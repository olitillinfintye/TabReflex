import type { IconId } from './icons.ts';

export type RoomState = 'LOBBY' | 'COUNTDOWN' | 'SPAWN_DELAY' | 'ACTIVE_SPAWN' | 'HIT_FEEDBACK' | 'ROUND_OVER'
  | 'TURN_ANNOUNCE' | 'PATTERN_PLAYBACK' | 'PLAYER_RECALL' | 'TURN_SUCCESS' | 'TURN_MISS' | 'TURN_PAUSED';
export type Game = 'reflex' | 'memory';
export type MemoryMode = 'elimination' | 'marathon';
export type Mode = 'bomb' | 'lives' | 'score' | 'chaos';
export type MisTapPolicy = 'forgiving' | 'strict';
export type Connection = 'CONNECTED' | 'RECONNECTING';

export interface Config {
  game: Game;
  /** One to three Reflex modes played together. */
  modes: Mode[];
  misTapPolicy: MisTapPolicy;
  memoryMode: MemoryMode;
  /** Marathon only, 3 to 10. */
  memoryRounds: number;
  /** Pattern length in round 1. */
  memoryStart: 3 | 4;
  memoryTimed: boolean;
}

export interface TurnResult {
  outcome: 'SUCCESS' | 'MISS';
  playerId: string;
  /** Steps tapped correctly. */
  steps: number;
  reason: 'WRONG_PHONE' | 'TIMEOUT' | 'DISCONNECTED' | null;
  /** After a miss, the phone that should have been tapped. */
  expectedId: string | null;
  out: boolean;
}

export interface MemoryView {
  turnId: number;
  round: number;
  /** Null when the match runs until one player is left. */
  rounds: number | null;
  length: number;
  activeId: string;
  /** Steps tapped correctly so far this turn. */
  step: number;
  /** Each phone's own note, in hertz. */
  notes: Record<string, number>;
  /** Time allowed per tap, or null when untimed. */
  recallMs: number | null;
  recallLeftMs: number | null;
  result: TurnResult | null;
}

/** What every phone may know about a player. The secret session id is never sent to others. */
export interface PublicPlayer {
  id: string;
  name: string;
  iconId: IconId | null;
  ready: boolean;
  connection: Connection;
  inRound: boolean;
  lives: number;
  score: number;
  pingMs: number | null;
}

export interface SpawnEvent {
  sequenceId: number;
  /** The phone that lights up. */
  deviceId: string;
  /** The player whose icon is shown; often not the phone's owner. */
  playerId: string;
  iconId: IconId;
  golden: boolean;
  visualMs: number;
  /** When taps stop counting: the fuse, or the end of a Score round if that comes first. */
  limitMs: number;
  /** Time already burnt; non-zero only when resyncing a phone mid-spawn. */
  elapsedMs: number;
  turn: number;
  timeLeftMs: number | null;
}

export interface DefusedEvent {
  sequenceId: number;
  deviceId: string;
  playerId: string;
  reactionMs: number;
  turn: number;
  points: number;
}

export interface PenaltyEvent {
  playerId: string;
  reason: 'TIMEOUT' | 'MISTAP';
  /** Null when the round has no hearts. */
  livesLeft: number | null;
  /** Null when the round has no points. */
  points: number | null;
}

export interface LeaderboardRow {
  id: string;
  name: string;
  iconId: IconId;
  hits: number;
  fastestMs: number | null;
  avgMs: number | null;
  score: number;
  lives: number;
  /** Memory Match: longest pattern repeated, and share of taps that were right. */
  longest?: number;
  accuracy?: number;
}

export interface RoundResult {
  /** Empty after a Memory Match. */
  modes: Mode[];
  reason: 'TIMEOUT' | 'MISTAP' | 'TIME_UP' | 'LAST_STANDING' | 'ROUNDS_DONE';
  loserId: string | null;
  winnerId: string | null;
  turns: number;
  fastest: { ms: number; playerId: string } | null;
  leaderboard: LeaderboardRow[];
  memory?: { variant: MemoryMode; rounds: number; longest: number };
}

export interface RoomSnapshot {
  roomId: string;
  hostId: string;
  state: RoomState;
  config: Config;
  players: PublicPlayer[];
  turn: number;
  targets: SpawnEvent[];
  timeLeftMs: number | null;
  countdown: number | null;
  result: RoundResult | null;
  /** Present while a Memory Match runs. */
  memory: MemoryView | null;
}

export type Ack<T = object> = ({ ok: true } & T) | { ok: false; error: string; code?: string };
export type AckFn<T = object> = (res: Ack<T>) => void;

/** When a finger landed, measured on the clock of the phone it landed on. */
export interface TapTiming {
  /** Reflex: ms since the icon appeared on that phone. */
  at?: number;
  /** Memory Match: the step that phone was showing, and the ms left on its timer. */
  step?: number;
  left?: number;
}

export interface ServerToClient {
  'room:state_sync': (s: RoomSnapshot) => void;
  'room:notice': (n: { text: string }) => void;
  'room:replaced': () => void;
  'room:closed': () => void;
  'game:countdown': (e: { secondsRemaining: number }) => void;
  'game:spawn': (e: SpawnEvent) => void;
  'game:cancelled': (e: { sequenceId: number }) => void;
  'game:defused': (e: DefusedEvent) => void;
  'game:penalty': (e: PenaltyEvent) => void;
  'game:over': (e: RoundResult) => void;
  'memory:turn_announce': (e: { turnId: number }) => void;
  'memory:playback_step': (e: { turnId: number; step: number; deviceId: string; flashMs: number }) => void;
  'memory:recall_start': (e: { turnId: number }) => void;
  'memory:step_hit': (e: { turnId: number; step: number; deviceId: string }) => void;
  'memory:turn_result': (e: TurnResult) => void;
  'net:ping': (cb: () => void) => void;
  'net:pings': (p: Record<string, number>) => void;
}

export interface ClientToServer {
  'room:create': (p: { sessionId: string; name: string }, cb: AckFn<{ roomId: string; playerId: string }>) => void;
  'room:join': (
    p: { roomId: string; sessionId: string; name: string; resume?: boolean },
    cb: AckFn<{ roomId: string; playerId: string }>,
  ) => void;
  'room:leave': () => void;
  'room:config': (p: Partial<Config>, cb: AckFn) => void;
  'player:select_icon': (p: { iconId: IconId }, cb: AckFn) => void;
  'player:toggle_ready': (p: { ready: boolean; name?: string }, cb: AckFn) => void;
  'game:start': (cb: AckFn) => void;
  'game:reset': (cb: AckFn) => void;
  /** `sequenceId` is the spawn id in Reflex and the turn id in Memory Match. */
  'game:tap': (p: { sequenceId: number } & TapTiming) => void;
  /** This phone's ring ran out untapped, so no tap from it is still on the way. */
  'game:expired': (p: { sequenceId: number; step?: number }) => void;
}
