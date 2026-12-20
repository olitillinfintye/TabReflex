import { isIconId, type IconId } from '../shared/icons.ts';
import {
  CHAOS_AFTER_TURN, COUNTDOWN_FROM, MAX_MODES, MAX_PLAYERS, MAX_TRAVEL_MS, MIN_PLAYERS, SCORE_ROUND_MS, START_LIVES, TAP_SLACK_MS, fuseMs,
} from '../shared/rules.ts';
import type {
  Ack, Config, LeaderboardRow, Mode, PublicPlayer, RoomSnapshot, RoomState, RoundResult, ServerToClient, SpawnEvent,
  TapTiming,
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
  /** The last few round trips. */
  pings: number[];
  dropTimer?: NodeJS.Timeout;
}

interface Target {
  seq: number;
  deviceId: string;
  playerId: string;
  iconId: IconId;
  golden: boolean;
  visualMs: number;
  limitMs: number;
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
    game: 'reflex', modes: ['bomb'], misTapPolicy: 'forgiving',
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
  /** Score time is up, but a tap made before the end may still be on its way. */
  private closing = false;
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
        defusedAt: 0, misses: 0, longest: 0, outAt: Infinity, pingMs: null, pings: [],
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
    player.pings = [];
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
      } else if (this.has('lives') && this.alive().length < 2) {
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
    if (Array.isArray(patch?.modes)) {
      const picked = (['bomb', 'lives', 'score', 'chaos'] as Mode[]).filter((m) => patch.modes!.includes(m));
      if (picked.length < 1 || picked.length > MAX_MODES) return fail(`Pick 1 to ${MAX_MODES} modes.`);
      this.config.modes = picked;
    }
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
    if (!p) return;
    p.pingMs = ms;
    p.pings = [...p.pings, ms].slice(-5);
  }

  /** A cautious guess at how long news takes to reach this phone and come back. */
  travel(playerId: string) {
    const pings = this.players.get(playerId)?.pings ?? [];
    return Math.min(MAX_TRAVEL_MS, pings.length ? Math.max(...pings) : 300);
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
      if (this.has('score')) {
        this.endsAt = Date.now() + SCORE_ROUND_MS;
        this.clockTimer = setTimeout(() => {
          this.closing = true;
          if (!this.targets.length) this.finish('TIME_UP', null);
        }, SCORE_ROUND_MS);
      }
      this.goSpawnDelay();
      this.sync();
    }, 1000);
  }

  /** A random pause, so players cannot tap blindly in rhythm. */
  private goSpawnDelay(ms = 200 + this.rng() * 300) {
    clearTimeout(this.phaseTimer);
    if (this.closing) return this.finish('TIME_UP', null);
    this.state = 'SPAWN_DELAY';
    this.phaseTimer = setTimeout(() => this.spawnWave(), ms);
  }

  private spawnWave() {
    this.state = 'ACTIVE_SPAWN';
    this.touch();
    const pair = this.has('chaos') && this.turn >= CHAOS_AFTER_TURN;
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
    const golden = this.has('score') && this.rng() < 0.12;
    const visualMs = Math.round(fuseMs(this.has('score') ? 'score' : 'bomb', this.level) * stretch * (golden ? 0.85 : 1));

    player.lastSeenSpawn = seq;
    this.lastPlayerId = player.id;
    this.recentDevices = [...this.recentDevices, device.id].slice(-5);

    const limitMs = Math.min(visualMs, this.timeLeft() ?? Infinity);
    const target: Target = {
      seq, deviceId: device.id, playerId: player.id, iconId: player.iconId!, golden, visualMs, limitMs, spawnedAt: Date.now(),
      timer: setTimeout(() => this.burnOut(target), limitMs + MAX_TRAVEL_MS),
    };
    this.targets.push(target);
    this.broadcast('game:spawn', this.spawnEvent(target));
  }

  /** Any finger on any phone. `sequenceId` is the spawn that phone believed was live. */
  tap(deviceId: string, sequenceId: unknown, timing: TapTiming = {}) {
    if (this.engine) return this.engine.tap(deviceId, sequenceId, timing);
    const device = this.players.get(deviceId);
    if (!device?.inRound || this.state !== 'ACTIVE_SPAWN') return;
    const own = this.targets.find((t) => t.deviceId === deviceId);
    if (own) {
      if (own.seq !== sequenceId) return;
      // Judge by when the finger landed on that phone, not by when the news got here.
      const elapsed = Date.now() - own.spawnedAt;
      const earliest = Math.max(0, elapsed - this.travel(deviceId) - 50);
      const at = Math.min(elapsed, Math.max(0, timing.at ?? earliest));
      // A claim faster than this phone's connection allows still counts as a hit, but earns no extra speed.
      if (at <= own.limitMs + TAP_SLACK_MS) this.defuse(own, device, Math.round(Math.max(at, earliest)));
      return;
    }
    if (this.config.misTapPolicy !== 'strict' || this.closing) return;
    if (!this.targets.some((t) => t.seq === sequenceId)) return; // a late tap meant for an earlier turn
    if (Date.now() - device.defusedAt < TIMING.doubleTapGuard) return;
    // A phone cannot tell whose finger hit it, so the player whose icon is burning pays.
    this.miss(this.targets[0].playerId, 'MISTAP');
  }

  /** The lit phone says its ring ended untapped. Messages keep their order, so no tap can still follow. */
  expired(deviceId: string, sequenceId: unknown, step?: unknown) {
    if (this.engine) return this.engine.expired(deviceId, sequenceId, step);
    const own = this.targets.find((t) => t.deviceId === deviceId && t.seq === sequenceId);
    if (own && Date.now() - own.spawnedAt >= own.limitMs) this.burnOut(own);
  }

  private burnOut(target: Target) {
    if (target.limitMs === target.visualMs) return this.miss(target.playerId, 'TIMEOUT');
    // The round ended before this fuse did, so nobody pays for it.
    this.dropTarget(target);
    if (!this.targets.length) this.finish('TIME_UP', null);
  }

  private defuse(target: Target, device: Player, reactionMs: number) {
    this.dropTarget(target);
    this.touch();
    const now = Date.now();
    const player = this.players.get(target.playerId)!;
    device.defusedAt = now;
    this.turn++;
    this.level++;
    player.hits++;
    player.totalMs += reactionMs;
    player.fastestMs = Math.min(player.fastestMs ?? Infinity, reactionMs);
    let points = 0;
    if (this.has('score')) {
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
    const [lives, score] = [this.has('lives'), this.has('score')];
    this.clearTargets();
    const player = this.players.get(playerId)!;
    const points = score ? -Math.min(100, player.score) : null;
    player.score += points ?? 0;
    if (lives) {
      player.lives--;
      if (player.lives === 0) {
        if (this.has('bomb') || this.alive().length < 2) return this.finish(reason, playerId);
        this.level = Math.max(1, Math.floor(this.level / 2));
      }
    } else if (this.has('bomb') || !score) return this.finish(reason, playerId);
    this.state = 'HIT_FEEDBACK';
    this.broadcast('game:penalty', { playerId, reason, livesLeft: lives ? player.lives : null, points });
    this.phaseTimer = setTimeout(
      () => this.goSpawnDelay(), lives ? TIMING.lifeLostPause : TIMING.scoreMissPause,
    );
    this.sync();
  }

  private finish(reason: RoundResult['reason'], loserId: string | null) {
    const [bomb, lives, score] = [this.has('bomb'), this.has('lives'), this.has('score')];
    const rows: LeaderboardRow[] = [...this.players.values()].filter((p) => p.inRound).map((p) => ({
      id: p.id, name: p.name, iconId: p.iconId!, hits: p.hits, fastestMs: p.fastestMs,
      avgMs: p.hits ? Math.round(p.totalMs / p.hits) : null, score: p.score, lives: p.lives,
    }));
    /** Whoever blew up or ran out of hearts ranks below everyone still in the game. */
    const safe = (r: LeaderboardRow) => (r.id === loserId || !r.lives ? 0 : 1);
    const main = (r: LeaderboardRow) => (score ? r.score : lives ? r.lives : 0);
    const avg = (r: LeaderboardRow) => r.avgMs ?? 1e9;
    rows.sort((a, b) => safe(b) - safe(a) || main(b) - main(a) || b.hits - a.hits || avg(a) - avg(b));
    const quickest = rows.filter((r) => r.fastestMs !== null).sort((a, b) => a.fastestMs! - b.fastestMs!)[0];
    this.conclude({
      modes: [...this.config.modes], reason, loserId,
      winnerId: score || (lives && !bomb) ? rows[0]?.id ?? null : null,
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
      visualMs: t.visualMs, limitMs: t.limitMs, elapsedMs: Date.now() - t.spawnedAt, turn: this.turn, timeLeftMs: this.timeLeft(),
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
  private has(mode: Mode) { return this.config.modes.includes(mode); }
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
    this.closing = false;
    this.countdown = null;
  }
}
