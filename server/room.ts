import { isIconId, type IconId } from '../shared/icons.ts';
import {
  CHAOS_AFTER_TURN, COUNTDOWN_FROM, GRACE_MS, MAX_PLAYERS, MIN_PLAYERS, SCORE_ROUND_MS, START_LIVES, fuseMs,
} from '../shared/rules.ts';
import type {
  Ack, Config, LeaderboardRow, Mode, PublicPlayer, RoomSnapshot, RoomState, RoundResult, ServerToClient, SpawnEvent,
} from '../shared/types.ts';
import { MemoryGame, type GameEngine } from './memory.ts';
import { deviceWeight, playerWeight, weightedPick, type Rng } from './rng.ts';

export const TIMING = {
  hitFeedback: 250,
  respawnAfterDrop: 400,
  lifeLostPause: 1300,
  scoreMissPause: 600,
  seatHold: 45_000,
  hostGrace: 10_000,
  /** In strict mode, a second finger landing on a phone that was just defused is not a mis-tap. */
  doubleTapGuard: 400,
};

export type Broadcast = <E extends keyof ServerToClient>(event: E, ...args: Parameters<ServerToClient[E]>) => void;

export interface Player {
  id: string;
  sessionId: string;
  socketId: string | null;
  name: string;
  iconId: IconId | null;
  ready: boolean;
  inRound: boolean;
  lives: number;
  score: number;
  hits: number;
  totalMs: number;
  /** Memory Match only. */
  misses: number;
  longest: number;
  outAt: number;
  fastestMs: number | null;
  lastSeenSpawn: number;
  defusedAt: number;
  pingMs: number | null;
  dropTimer?: NodeJS.Timeout;
}

interface Target {
  seq: number;
  deviceId: string;
  playerId: string;
  iconId: IconId;
  golden: boolean;
  visualMs: number;
  spawnedAt: number;
  timer: NodeJS.Timeout;
}

const fail = (error: string, code?: string): Ack => ({ ok: false, error, code });
const OK: Ack = { ok: true };
let nextPlayerId = 1;

/** One table. Owns every timer and decides every hit and miss; phones only display and report taps. */
export class Room {
  state: RoomState = 'LOBBY';
  config: Config = {
    game: 'reflex', mode: 'bomb', misTapPolicy: 'forgiving',
    memoryMode: 'elimination', memoryRounds: 5, memoryStart: 3, memoryTimed: true,
  };
  players = new Map<string, Player>();
  hostId = '';
  turn = 0;
  targets: Target[] = [];
  result: RoundResult | null = null;
  lastActivityAt = Date.now();
  emptySince: number | null = null;

  /** Set while a Memory Match runs. Null means this class plays Reflex itself. */
  engine: GameEngine | null = null;
  private seq = 0;
  /** Position on the difficulty curve. Follows the turn count except after an elimination. */
  private level = 1;
  private recentDevices: string[] = [];
  private lastPlayerId: string | null = null;
  private countdown: number | null = null;
  private endsAt: number | null = null;
  private phaseTimer?: NodeJS.Timeout;
  private clockTimer?: NodeJS.Timeout;
  private hostTimer?: NodeJS.Timeout;

  constructor(
    readonly id: string, readonly broadcast: Broadcast, private rng: Rng = Math.random,
    /** 1 for solo practice, which runs this same class inside the browser. */
    private minPlayers = MIN_PLAYERS,
  ) {}

  // ---------- roster ----------

  join(sessionId: string, socketId: string, name: string): Ack<{ player: Player; oldSocketId: string | null }> {
    this.touch();
    let player = this.bySession(sessionId);
    let oldSocketId: string | null = null;
    if (player) {
      if (player.socketId !== socketId) oldSocketId = player.socketId;
      player.socketId = socketId;
      clearTimeout(player.dropTimer);
      if (name && this.state === 'LOBBY') player.name = name;
    } else {
      if (this.players.size >= MAX_PLAYERS) return { ok: false, error: 'This table is full (10 phones max).', code: 'FULL' };
      player = {
        id: `p${nextPlayerId++}`, sessionId, socketId, name: name || this.defaultName(), iconId: null, ready: false,
        inRound: false, lives: START_LIVES, score: 0, hits: 0, totalMs: 0, fastestMs: null, lastSeenSpawn: 0,
        defusedAt: 0, misses: 0, longest: 0, outAt: Infinity, pingMs: null,
      };
      this.players.set(player.id, player);
    }
    this.emptySince = null;
    if (!this.players.has(this.hostId)) this.hostId = player.id;
    if (player.id === this.hostId) clearTimeout(this.hostTimer);
    this.engine?.phoneBack();
    this.sync();
    return { ok: true, player, oldSocketId };
  }

  /** The socket dropped. Hold the seat and icon for a while in case the phone comes back. */
  disconnect(playerId: string, socketId: string) {
    const player = this.players.get(playerId);
    if (!player || player.socketId !== socketId) return; // already reconnected on a newer socket
    player.socketId = null;
    player.pingMs = null;
    clearTimeout(player.dropTimer);
    player.dropTimer = setTimeout(() => this.remove(playerId), TIMING.seatHold);
    if (playerId === this.hostId) {
      clearTimeout(this.hostTimer);
      this.hostTimer = setTimeout(() => this.migrateHost(), TIMING.hostGrace);
    }
    this.afterPhoneLost(playerId);
  }

  remove(playerId: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    clearTimeout(player.dropTimer);
    this.players.delete(playerId);
    if (playerId === this.hostId) this.migrateHost(false);
    this.afterPhoneLost(playerId);
  }

  private migrateHost(announce = true) {
    clearTimeout(this.hostTimer);
    const next = this.connected()[0] ?? [...this.players.values()][0];
    if (!next || next.id === this.hostId) return;
    this.hostId = next.id;
    this.broadcast('room:notice', { text: `${next.name} is the new host!` });
    if (announce) this.sync();
  }

  private afterPhoneLost(playerId: string) {
    if (this.connected().length === 0) this.emptySince ??= Date.now();
    if (this.engine) this.engine.phoneLost(playerId);
    else if (this.inPlay()) {
      if (this.devices().length < MIN_PLAYERS) {
        return this.abandon('Round stopped: at least 2 connected phones are needed.');
      } else if (this.config.mode === 'lives' && this.alive().length < 2) {
        this.finish('LAST_STANDING', null);
        return;
      } else {
        // An icon on a phone that just vanished (or of a player who left) cannot be tapped fairly.
        const gone = !this.players.has(playerId);
        const unfair = this.targets.filter((t) => t.deviceId === playerId || (gone && t.playerId === playerId));
        for (const t of unfair) {
          this.dropTarget(t);
          this.broadcast('game:cancelled', { sequenceId: t.seq });
        }
        if (unfair.length && !this.targets.length) this.goSpawnDelay(TIMING.respawnAfterDrop);
      }
    }
    this.sync();
  }

  /** Calls the round off and returns everyone to the lobby. */
  abandon(text: string) {
    this.stopTimers();
    this.state = 'LOBBY';
    for (const p of this.players.values()) p.inRound = false;
    this.broadcast('room:notice', { text });
    this.sync();
  }

  selectIcon(playerId: string, iconId: unknown): Ack {
    const player = this.players.get(playerId);
    if (!player) return fail('You are not at this table.');
    if (!isIconId(iconId)) return fail('Unknown icon.');
    if (!this.canEditSeat(player)) return fail('Icons are locked during a round.');
    // Node handles one message at a time, so this check and the claim below cannot interleave.
    const owner = [...this.players.values()].find((p) => p.iconId === iconId && p !== player);
    if (owner) return fail(`${owner.name} already took that icon. Pick another!`, 'TAKEN');
    if (player.ready) return fail('Tap "Not ready" first to change your icon.');
    player.iconId = iconId;
    this.touch();
    this.sync();
    return OK;
  }

  setReady(playerId: string, ready: unknown, name = ''): Ack {
    const player = this.players.get(playerId);
    if (!player) return fail('You are not at this table.');
    if (!this.canEditSeat(player)) return fail('Wait for the round to finish.');
    if (!player.iconId) return fail('Pick a hero icon first!');
    if (name) player.name = name;
    player.ready = ready === true;
    this.touch();
    this.sync();
    return OK;
  }

  setConfig(playerId: string, patch: Partial<Config> | null | undefined): Ack {
    if (playerId !== this.hostId) return fail('Only the host can change the rules.');
    if (this.inPlay()) return fail('Rules can only change between rounds.');
    const modes: Mode[] = ['bomb', 'lives', 'score', 'chaos'];
    if (patch?.mode && modes.includes(patch.mode)) this.config.mode = patch.mode;
    if (patch?.misTapPolicy === 'forgiving' || patch?.misTapPolicy === 'strict') this.config.misTapPolicy = patch.misTapPolicy;
    if (patch?.game === 'reflex' || patch?.game === 'memory') this.config.game = patch.game;
    if (patch?.memoryMode === 'elimination' || patch?.memoryMode === 'marathon') this.config.memoryMode = patch.memoryMode;
    if (patch?.memoryStart === 3 || patch?.memoryStart === 4) this.config.memoryStart = patch.memoryStart;
    if (typeof patch?.memoryTimed === 'boolean') this.config.memoryTimed = patch.memoryTimed;
    const rounds = patch?.memoryRounds;
    if (Number.isInteger(rounds) && rounds! >= 3 && rounds! <= 10) this.config.memoryRounds = rounds!;
    this.touch();
    this.sync();
    return OK;
  }

  setPing(playerId: string, ms: number) {
    const p = this.players.get(playerId);
    if (p) p.pingMs = ms;
  }

  // ---------- round flow ----------

  start(playerId: string): Ack {
    if (playerId !== this.hostId) return fail('Only the host can start.');
    if (this.state !== 'LOBBY' && this.state !== 'ROUND_OVER') return fail('The round is already running.');
    const roster = this.connected().filter((p) => p.ready && p.iconId);
    if (roster.length < this.minPlayers) return fail('At least 2 players must be ready.');
    this.stopTimers();
    this.touch();
    this.turn = 0;
    this.seq = 0;
    this.level = 1;
    this.recentDevices = [];
    this.lastPlayerId = null;
    this.result = null;
    for (const p of this.players.values()) {
      Object.assign(p, {
        inRound: roster.includes(p), lives: START_LIVES, score: 0, hits: 0, totalMs: 0, fastestMs: null,
        lastSeenSpawn: 0, defusedAt: 0, misses: 0, longest: 0, outAt: Infinity,
      });
    }
    if (this.config.game === 'memory') this.engine = new MemoryGame(this, roster, this.rng);
    this.state = 'COUNTDOWN';
    this.countdown = COUNTDOWN_FROM;
    this.sync();
    this.tickCountdown();
    return OK;
  }

  reset(playerId: string): Ack {
    if (playerId !== this.hostId) return fail('Only the host can do that.');
    if (this.state !== 'ROUND_OVER') return fail('The round is still running.');
    this.stopTimers();
    this.state = 'LOBBY';
    this.result = null;
    for (const p of this.players.values()) p.inRound = false;
    this.touch();
    this.sync();
    return OK;
  }

  private tickCountdown() {
    this.broadcast('game:countdown', { secondsRemaining: this.countdown! });
    this.phaseTimer = setTimeout(() => {
      this.countdown!--;
      if (this.countdown! > 0) return this.tickCountdown();
      this.countdown = null;
      if (this.engine) return this.engine.begin();
      if (this.config.mode === 'score') {
        this.endsAt = Date.now() + SCORE_ROUND_MS;
        this.clockTimer = setTimeout(() => this.finish('TIME_UP', null), SCORE_ROUND_MS);
      }
      this.goSpawnDelay();
      this.sync();
    }, 1000);
  }

  /** A random pause, so players cannot tap blindly in rhythm. */
  private goSpawnDelay(ms = 200 + this.rng() * 300) {
    clearTimeout(this.phaseTimer);
    this.state = 'SPAWN_DELAY';
    this.phaseTimer = setTimeout(() => this.spawnWave(), ms);
  }

  private spawnWave() {
    this.state = 'ACTIVE_SPAWN';
    this.touch();
    const pair = this.config.mode === 'chaos' && this.turn >= CHAOS_AFTER_TURN;
    this.spawn(pair ? 1.15 : 1);
    if (pair) this.spawn(1.4); // the second fuse runs a little longer so both can be reached
  }

  private spawn(stretch: number) {
    const litDevices = new Set(this.targets.map((t) => t.deviceId));
    const litPlayers = new Set(this.targets.map((t) => t.playerId));
    const devices = this.devices().filter((d) => !litDevices.has(d.id));
    const alive = this.alive().filter((p) => !litPlayers.has(p.id));
    const online = alive.filter((p) => p.socketId);
    const pool = online.length ? online : alive;
    if (!devices.length || !pool.length) return;

    const device = weightedPick(devices, (d) => deviceWeight(d.id, this.recentDevices, devices.length), this.rng);
    const seq = ++this.seq;
    const player = weightedPick(
      pool, (p) => playerWeight(seq - 1 - p.lastSeenSpawn, p.id === this.lastPlayerId), this.rng,
    );
    const golden = this.config.mode === 'score' && this.rng() < 0.12;
    const visualMs = Math.round(fuseMs(this.config.mode, this.level) * stretch * (golden ? 0.85 : 1));

    player.lastSeenSpawn = seq;
    this.lastPlayerId = player.id;
    this.recentDevices = [...this.recentDevices, device.id].slice(-5);

    const target: Target = {
      seq, deviceId: device.id, playerId: player.id, iconId: player.iconId!, golden, visualMs, spawnedAt: Date.now(),
      timer: setTimeout(() => this.miss(player.id, 'TIMEOUT'), visualMs + GRACE_MS),
    };
    this.targets.push(target);
    this.broadcast('game:spawn', this.spawnEvent(target));
  }

  /** Any finger on any phone. `sequenceId` is the spawn that phone believed was live. */
  tap(deviceId: string, sequenceId: unknown) {
    if (this.engine) return this.engine.tap(deviceId, sequenceId);
    const device = this.players.get(deviceId);
    if (!device?.inRound || this.state !== 'ACTIVE_SPAWN') return;
    const own = this.targets.find((t) => t.deviceId === deviceId);
    if (own) {
      if (own.seq === sequenceId) this.defuse(own, device);
      return;
    }
    if (this.config.misTapPolicy !== 'strict') return;
    if (!this.targets.some((t) => t.seq === sequenceId)) return; // a late tap meant for an earlier turn
    if (Date.now() - device.defusedAt < TIMING.doubleTapGuard) return;
    // A phone cannot tell whose finger hit it, so the player whose icon is burning pays.
    this.miss(this.targets[0].playerId, 'MISTAP');
  }

  private defuse(target: Target, device: Player) {
    this.dropTarget(target);
    this.touch();
    const now = Date.now();
    const reactionMs = now - target.spawnedAt;
    const player = this.players.get(target.playerId)!;
    device.defusedAt = now;
    this.turn++;
    this.level++;
    player.hits++;
    player.totalMs += reactionMs;
    player.fastestMs = Math.min(player.fastestMs ?? Infinity, reactionMs);
    let points = 0;
    if (this.config.mode === 'score') {
      points = 100 + Math.round(200 * Math.max(0, 1 - reactionMs / target.visualMs));
      if (target.golden) points *= 2;
      player.score += points;
    }
    this.broadcast('game:defused', {
      sequenceId: target.seq, deviceId: target.deviceId, playerId: target.playerId, reactionMs, turn: this.turn, points,
    });
    if (this.targets.length) return; // chaos: the other fuse is still burning
    this.state = 'HIT_FEEDBACK';
    this.phaseTimer = setTimeout(() => this.goSpawnDelay(), TIMING.hitFeedback);
  }

  private miss(playerId: string, reason: 'TIMEOUT' | 'MISTAP') {
    const { mode } = this.config;
    if (mode === 'bomb' || mode === 'chaos') return this.finish(reason, playerId);

    this.clearTargets();
    const player = this.players.get(playerId)!;
    let points = 0;
    if (mode === 'lives') {
      player.lives--;
      if (player.lives === 0) {
        if (this.alive().length < 2) return this.finish(reason, playerId);
        this.level = Math.max(1, Math.floor(this.level / 2));
      }
    } else {
      points = -Math.min(100, player.score);
      player.score += points;
    }
    this.state = 'HIT_FEEDBACK';
    this.broadcast('game:penalty', { playerId, reason, mode, livesLeft: player.lives, points });
    this.phaseTimer = setTimeout(
      () => this.goSpawnDelay(), mode === 'lives' ? TIMING.lifeLostPause : TIMING.scoreMissPause,
    );
    this.sync();
  }

  private finish(reason: RoundResult['reason'], loserId: string | null) {
    const { mode } = this.config;
    const rows: LeaderboardRow[] = [...this.players.values()].filter((p) => p.inRound).map((p) => ({
      id: p.id, name: p.name, iconId: p.iconId!, hits: p.hits, fastestMs: p.fastestMs,
      avgMs: p.hits ? Math.round(p.totalMs / p.hits) : null, score: p.score, lives: p.lives,
    }));
    const main = (r: LeaderboardRow) => (mode === 'score' ? r.score : mode === 'lives' ? r.lives : r.id === loserId ? 0 : 1);
    const avg = (r: LeaderboardRow) => r.avgMs ?? 1e9;
    rows.sort((a, b) => main(b) - main(a) || b.hits - a.hits || avg(a) - avg(b));
    const quickest = rows.filter((r) => r.fastestMs !== null).sort((a, b) => a.fastestMs! - b.fastestMs!)[0];
    this.conclude({
      mode, reason, loserId,
      winnerId: mode === 'score' || mode === 'lives' ? rows[0]?.id ?? null : null,
      turns: this.turn,
      fastest: quickest ? { ms: quickest.fastestMs!, playerId: quickest.id } : null,
      leaderboard: rows,
    });
  }

  conclude(result: RoundResult) {
    this.stopTimers();
    this.state = 'ROUND_OVER';
    this.result = result;
    this.touch();
    this.broadcast('game:over', this.result);
    this.sync();
  }

  // ---------- helpers ----------

  snapshot(): RoomSnapshot {
    return {
      roomId: this.id, hostId: this.hostId, state: this.state, config: { ...this.config },
      players: [...this.players.values()].map((p): PublicPlayer => ({
        id: p.id, name: p.name, iconId: p.iconId, ready: p.ready, connection: p.socketId ? 'CONNECTED' : 'RECONNECTING',
        inRound: p.inRound, lives: p.lives, score: p.score, pingMs: p.pingMs,
      })),
      turn: this.turn, targets: this.targets.map((t) => this.spawnEvent(t)),
      timeLeftMs: this.timeLeft(), countdown: this.countdown, result: this.result,
      memory: this.engine?.view() ?? null,
    };
  }

  private spawnEvent(t: Target): SpawnEvent {
    return {
      sequenceId: t.seq, deviceId: t.deviceId, playerId: t.playerId, iconId: t.iconId, golden: t.golden,
      visualMs: t.visualMs, elapsedMs: Date.now() - t.spawnedAt, turn: this.turn, timeLeftMs: this.timeLeft(),
    };
  }

  sync() { this.broadcast('room:state_sync', this.snapshot()); }

  dispose() {
    this.stopTimers();
    clearTimeout(this.hostTimer);
    for (const p of this.players.values()) clearTimeout(p.dropTimer);
  }

  connected() { return [...this.players.values()].filter((p) => p.socketId); }
  /** Phones that can light up. Eliminated players' phones still count as board tiles. */
  devices() { return this.connected().filter((p) => p.inRound); }
  roster() { return [...this.players.values()].filter((p) => p.inRound); }
  alive() { return this.roster().filter((p) => p.lives > 0); }
  private inPlay() { return this.state !== 'LOBBY' && this.state !== 'ROUND_OVER'; }
  private canEditSeat(p: Player) { return !p.inRound || !this.inPlay(); }
  private bySession(sessionId: string) { return [...this.players.values()].find((p) => p.sessionId === sessionId); }
  touch() { this.lastActivityAt = Date.now(); }
  private timeLeft() { return this.endsAt === null ? null : Math.max(0, this.endsAt - Date.now()); }

  private defaultName() {
    const used = new Set([...this.players.values()].map((p) => p.name));
    let n = 1;
    while (used.has(`Player ${n}`)) n++;
    return `Player ${n}`;
  }

  private dropTarget(target: Target) {
    clearTimeout(target.timer);
    this.targets = this.targets.filter((t) => t !== target);
  }

  private clearTargets() { for (const t of this.targets) this.dropTarget(t); }

  private stopTimers() {
    this.engine?.stop();
    this.engine = null;
    this.clearTargets();
    clearTimeout(this.phaseTimer);
    clearTimeout(this.clockTimer);
    this.endsAt = null;
    this.countdown = null;
  }
}
