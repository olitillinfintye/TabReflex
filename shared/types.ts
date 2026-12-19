import type { IconId } from './icons.ts';

export type RoomState = 'LOBBY' | 'COUNTDOWN' | 'SPAWN_DELAY' | 'ACTIVE_SPAWN' | 'HIT_FEEDBACK' | 'ROUND_OVER';
export type Mode = 'bomb' | 'lives' | 'score' | 'chaos';
export type MisTapPolicy = 'forgiving' | 'strict';
export type Connection = 'CONNECTED' | 'RECONNECTING';

export interface Config {
  mode: Mode;
  misTapPolicy: MisTapPolicy;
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
  mode: Mode;
  livesLeft: number;
  points: number;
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
}

export interface RoundResult {
  mode: Mode;
  reason: 'TIMEOUT' | 'MISTAP' | 'TIME_UP' | 'LAST_STANDING';
  loserId: string | null;
  winnerId: string | null;
  turns: number;
  fastest: { ms: number; playerId: string } | null;
  leaderboard: LeaderboardRow[];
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
}

export type Ack<T = object> = ({ ok: true } & T) | { ok: false; error: string; code?: string };
export type AckFn<T = object> = (res: Ack<T>) => void;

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
  'game:tap': (p: { sequenceId: number }) => void;
}
