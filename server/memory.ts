import {
  MAX_TRAVEL_MS, MEMORY_MIN_PHONES, MEMORY_POINTS, NOTES, TAP_SLACK_MS, memoryPace, shuffled,
} from '../shared/rules.ts';
import type { LeaderboardRow, MemoryView, TapTiming, TurnResult } from '../shared/types.ts';
import type { Player, Room } from './room.ts';
import { weightedPick, type Rng } from './rng.ts';

export const MEMORY_TIMING = {
  announce: 1800,
  /** Dark pause after the splash. It has the same colour as a flash, so step 1 would blend into it. */
  leadIn: 500,
  afterPlayback: 150,
  /** Taps are ignored for a moment after the table unlocks, so a hovering hand costs nothing. */
  arm: 400,
  /** Keeps the last tapped phone lit before the whole table celebrates. */
  lastTap: 300,
  success: 1600,
  miss: 1800,
  reconnect: 5000,
  /** Two phones have two connections, so quick taps can arrive in the wrong order. Wait at least this long before
   * calling a miss, and longer if the phone that should have been tapped is slow. */
  reorder: 150,
  reorderMax: 600,
};

/** What a game mode must provide to run at a table. The room keeps seats, icons, host and connections. */
export interface GameEngine {
  begin(): void;
  /** `turnId` is the turn that phone believed was running. */
  tap(deviceId: string, turnId: unknown, timing: TapTiming): void;
  /** That phone's timer for `step` ran out with no tap. */
  expired(deviceId: string, turnId: unknown, step: unknown): void;
  phoneLost(playerId: string): void;
  phoneBack(): void;
  stop(): void;
  view(): MemoryView;
}

/** Random phones for one turn. The same phone may repeat, but rarely twice running and never three times with 3+ phones. */
export function makeSequence(phones: string[], length: number, rng: Rng): string[] {
  const seq: string[] = [];
  const again = phones.length >= 4 ? 0.45 : 0.65;
  while (seq.length < length) {
    const [last, before] = [seq.at(-1), seq.at(-2)];
    const pool = phones.length >= 3 && last !== undefined && last === before ? phones.filter((p) => p !== last) : phones;
    seq.push(weightedPick(pool, (p) => (p === last ? again : 1), rng));
  }
  return seq;
}

/** Memory Match: one player at a time repeats a pattern of flashing phones. */
export class MemoryGame implements GameEngine {
  sequence: string[] = [];
  step = 0;
  round = 1;
  turnId = 0;
  activeId = '';

  private queue: string[];
  private cursor = -1;
  private notes: Record<string, number>;
  private result: TurnResult | null = null;
  private recallMs: number | null = null;
  private deadline: number | null = null;
  private armedAt = 0;
  /** Taps that look wrong, held briefly in case the right one is still on its way. */
  private held: string[] = [];
  /** Phones whose timer for this step has run out. */
  private spent = new Set<string>();
  /** After a pause: replay this player's turn, or move on to the next player. */
  private resume: 'turn' | 'next' = 'turn';
  private timer?: NodeJS.Timeout;
  private heldTimer?: NodeJS.Timeout;

  constructor(private room: Room, roster: Player[], private rng: Rng) {
    this.queue = shuffled(roster.map((p) => p.id), rng);
    this.notes = Object.fromEntries(roster.map((p, i) => [p.id, NOTES[i]]));
  }

  private get elimination() { return this.room.config.memoryMode === 'elimination'; }
  private get length() { return this.room.config.memoryStart + this.round - 1; }
  private get active() { return this.room.players.get(this.activeId); }
  private get inTurn() { return ['TURN_ANNOUNCE', 'PATTERN_PLAYBACK', 'PLAYER_RECALL'].includes(this.room.state); }

  begin() { this.nextTurn(); }

  stop() {
    clearTimeout(this.timer);
    clearTimeout(this.heldTimer);
    this.held = [];
    this.spent.clear();
    this.deadline = null;
  }

  private after(ms: number, run: () => void) {
    clearTimeout(this.timer);
    this.timer = setTimeout(run, ms);
  }

  // ---------- turns ----------

  private nextTurn() {
    this.stop();
    if (this.elimination && this.room.alive().length < 2) return this.over();
    const ready = this.room.alive().filter((p) => p.socketId).map((p) => p.id);
    if (!ready.length || this.room.devices().length < MEMORY_MIN_PHONES) return this.pause('next');
    do {
      if (++this.cursor >= this.queue.length) {
        this.cursor = 0;
        this.round++;
        if (!this.elimination && this.round > this.room.config.memoryRounds) return this.over();
      }
    } while (!ready.includes(this.queue[this.cursor]));
    this.activeId = this.queue[this.cursor];
    this.announce();
  }

  private announce() {
    this.stop();
    this.room.touch();
    this.turnId++;
    this.step = 0;
    this.result = null;
    const pace = memoryPace(this.round);
    this.recallMs = this.room.config.memoryTimed ? pace.recallMs : null;
    this.sequence = makeSequence(this.room.devices().map((p) => p.id), this.length, this.rng);
    this.room.state = 'TURN_ANNOUNCE';
    this.room.sync();
    this.room.broadcast('memory:turn_announce', { turnId: this.turnId });
    this.after(MEMORY_TIMING.announce, () => {
      this.room.state = 'PATTERN_PLAYBACK';
      this.room.sync();
      this.after(MEMORY_TIMING.leadIn, () => this.play(0, pace.flashMs, pace.gapMs));
    });
  }

  private play(step: number, flashMs: number, gapMs: number) {
    this.room.broadcast('memory:playback_step', { turnId: this.turnId, step, deviceId: this.sequence[step], flashMs });
    if (step + 1 < this.sequence.length) this.after(flashMs + gapMs, () => this.play(step + 1, flashMs, gapMs));
    else this.after(flashMs + MEMORY_TIMING.afterPlayback, () => this.recall());
  }

  private recall() {
    this.room.state = 'PLAYER_RECALL';
    this.armedAt = Date.now() + MEMORY_TIMING.arm;
    this.armTimeout(MEMORY_TIMING.arm);
    this.room.sync();
    this.room.broadcast('memory:recall_start', { turnId: this.turnId });
  }

  private armTimeout(extra = 0) {
    if (this.recallMs === null) return;
    const ms = this.recallMs + extra;
    this.deadline = Date.now() + ms;
    this.spent.clear();
    this.after(ms + MAX_TRAVEL_MS, () => this.timeUp());
  }

  private timeUp() { this.miss(this.held.length ? 'WRONG_PHONE' : 'TIMEOUT'); }

  /** Any phone may have the last tap on its way, so wait until all of them say they do not. */
  expired(deviceId: string, turnId: unknown, step: unknown) {
    if (this.deadline === null || turnId !== this.turnId || step !== this.step || Date.now() < this.deadline) return;
    this.spent.add(deviceId);
    if (this.room.devices().every((p) => this.spent.has(p.id))) this.timeUp();
  }

  tap(deviceId: string, turnId: unknown, timing: TapTiming = {}) {
    if (this.room.state !== 'PLAYER_RECALL' || turnId !== this.turnId || Date.now() < this.armedAt) return;
    if (this.step >= this.sequence.length || !(deviceId in this.notes)) return;
    if (this.deadline !== null && !((timing.step ?? this.step) < this.step)) {
      const left = timing.left ?? this.deadline - Date.now() + this.room.travel(deviceId);
      if (left < -TAP_SLACK_MS) return; // the finger landed after that phone's timer ran out
    }
    if (deviceId !== this.sequence[this.step]) {
      this.held.push(deviceId);
      if (this.step + this.held.length >= this.sequence.length) return this.miss('WRONG_PHONE'); // no room left for the right one
      if (this.held.length === 1) this.awaitRight();
      return;
    }
    this.hit();
    for (let i; (i = this.held.indexOf(this.sequence[this.step])) >= 0;) {
      this.held.splice(i, 1);
      this.hit();
    }
    clearTimeout(this.heldTimer);
    if (this.held.length && this.step < this.sequence.length) this.awaitRight();
  }

  private awaitRight() {
    const wait = Math.max(MEMORY_TIMING.reorder, Math.min(MEMORY_TIMING.reorderMax, this.room.travel(this.sequence[this.step])));
    this.heldTimer = setTimeout(() => this.miss('WRONG_PHONE'), wait);
  }

  private hit() {
    const player = this.active!;
    const deviceId = this.sequence[this.step++];
    player.hits++;
    if (!this.elimination) player.score += MEMORY_POINTS.step;
    this.room.touch();
    this.armTimeout();
    this.room.broadcast('memory:step_hit', { turnId: this.turnId, step: this.step, deviceId });
    if (this.step === this.sequence.length) {
      this.deadline = null;
      this.after(MEMORY_TIMING.lastTap, () => this.success());
    }
  }

  private success() {
    if (this.held.length) return this.miss('WRONG_PHONE'); // an extra tap landed before the last right one
    const player = this.active!;
    const steps = this.sequence.length;
    player.longest = Math.max(player.longest, steps);
    if (!this.elimination) player.score += MEMORY_POINTS.clear * steps;
    this.settle({ outcome: 'SUCCESS', playerId: player.id, steps, expectedId: null, reason: null, out: false });
  }

  private miss(reason: NonNullable<TurnResult['reason']>) {
    const player = this.active!;
    player.misses++;
    if (this.elimination) {
      player.lives = 0;
      player.outAt = this.turnId;
    }
    this.settle({
      outcome: 'MISS', playerId: player.id, steps: this.step, reason, out: this.elimination,
      expectedId: reason === 'DISCONNECTED' ? null : this.sequence[this.step] ?? null,
    });
  }

  private settle(result: TurnResult) {
    this.stop();
    const won = result.outcome === 'SUCCESS';
    this.result = result;
    this.room.state = won ? 'TURN_SUCCESS' : 'TURN_MISS';
    this.room.turn = this.turnId;
    this.room.sync();
    this.room.broadcast('memory:turn_result', result);
    this.after(won ? MEMORY_TIMING.success : MEMORY_TIMING.miss, () => this.nextTurn());
  }

  // ---------- phones coming and going ----------

  phoneLost(playerId: string) {
    if (this.elimination && this.room.alive().length < 2 && this.room.state !== 'COUNTDOWN') return this.over();
    if (this.room.state === 'TURN_PAUSED') {
      if (this.resume === 'turn' && !this.active) this.nextTurn(); // they left for good
      return;
    }
    if (!this.inTurn) return;
    if (!this.active) return this.nextTurn();
    if (playerId === this.activeId) return this.pause('turn');
    if (!this.sequence.includes(playerId)) return;
    if (this.room.devices().length < MEMORY_MIN_PHONES) return this.pause('turn');
    this.room.broadcast('room:notice', { text: 'Phone disconnected. Replaying the turn!' });
    this.announce();
  }

  phoneBack() {
    if (this.room.state !== 'TURN_PAUSED' || this.room.devices().length < MEMORY_MIN_PHONES) return;
    if (this.resume === 'next') this.nextTurn();
    else if (this.active?.socketId) this.announce();
  }

  /** Give a dropped phone a few seconds to come back before carrying on without it. */
  private pause(resume: 'turn' | 'next') {
    this.stop();
    this.resume = resume;
    this.room.state = 'TURN_PAUSED';
    this.room.sync();
    this.after(MEMORY_TIMING.reconnect, () => {
      if (this.room.devices().length < MEMORY_MIN_PHONES) {
        return this.room.abandon('Memory Match needs at least 2 connected phones on the table.');
      }
      if (resume === 'next') return this.nextTurn();
      if (this.active?.socketId) return this.announce();
      if (this.elimination && this.active) return this.miss('DISCONNECTED');
      this.room.broadcast('room:notice', { text: `${this.active?.name ?? 'A player'} is offline. Skipping their turn.` });
      this.nextTurn();
    });
  }

  // ---------- results ----------

  private over() {
    const played = this.room.roster();
    const row = (p: Player): LeaderboardRow => ({
      id: p.id, name: p.name, iconId: p.iconId!, hits: p.hits, fastestMs: null, avgMs: null, score: p.score, lives: p.lives,
      longest: p.longest, accuracy: p.hits + p.misses ? Math.round((100 * p.hits) / (p.hits + p.misses)) : undefined,
    });
    const main = (p: Player) => (this.elimination ? p.outAt : p.score);
    played.sort((a, b) => (main(a) === main(b) ? 0 : main(b) - main(a)) || b.longest - a.longest || b.hits - a.hits);
    const last = this.elimination ? this.round : Math.min(this.round, this.room.config.memoryRounds);
    this.room.conclude({
      modes: [], reason: this.elimination ? 'LAST_STANDING' : 'ROUNDS_DONE', loserId: null, winnerId: played[0]?.id ?? null,
      turns: this.turnId, fastest: null, leaderboard: played.map(row),
      memory: { variant: this.room.config.memoryMode, rounds: last, longest: Math.max(0, ...played.map((p) => p.longest)) },
    });
  }

  /** Never includes the pattern: a curious player could read it from the network. */
  view(): MemoryView {
    return {
      turnId: this.turnId, round: this.round, rounds: this.elimination ? null : this.room.config.memoryRounds,
      length: this.length, activeId: this.activeId, step: this.step, notes: this.notes, recallMs: this.recallMs,
      recallLeftMs: this.deadline === null ? null : Math.max(0, this.deadline - Date.now()), result: this.result,
    };
  }
}
