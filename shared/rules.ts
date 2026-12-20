import type { Mode, TapTiming } from './types.ts';

export const MAX_PLAYERS = 10;
export const MIN_PLAYERS = 2;
export const START_LIVES = 3;
export const SCORE_ROUND_MS = 60_000;
export const CHAOS_AFTER_TURN = 10;
/** A phone shows things a moment after they happen, so a tap this much past the end of the ring still counts. */
export const TAP_SLACK_MS = 60;
/** When a phone reports that its ring ended untapped. Later than the slack, so a last-moment tap goes first. */
export const EXPIRE_MS = 100;
/** Longest the server waits past the end of a ring for news from a slow phone. */
export const MAX_TRAVEL_MS = 800;
export const MAX_MODES = 3;
export const COUNTDOWN_FROM = 3;
export const HIGH_PING_MS = 150;

interface Curve { startMs: number; floorMs: number; decay: number }

export const CURVES: Record<Mode, Curve> = {
  bomb: { startMs: 2200, floorMs: 750, decay: 0.9 },
  lives: { startMs: 2200, floorMs: 750, decay: 0.9 },
  chaos: { startMs: 2200, floorMs: 750, decay: 0.9 },
  score: { startMs: 1700, floorMs: 1000, decay: 0.9 },
};

/** Timing sent by a phone. Never trust it: keep only finite numbers. */
export function cleanTiming(raw: unknown): TapTiming {
  const p = (raw ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return { at: num(p.at), step: num(p.step), left: num(p.left) };
}

/** Fuse length shown to players on spawn n (1-based): floor + (start - floor) * decay^(n-1). */
export function fuseMs(mode: Mode, n: number): number {
  const c = CURVES[mode];
  return Math.round(c.floorMs + (c.startMs - c.floorMs) * c.decay ** (Math.max(1, n) - 1));
}

// ---------- Memory Match ----------

export const MEMORY_MIN_PHONES = 2;
export const MEMORY_POINTS = { step: 25, clear: 100 };
/** C major pentatonic: any order of these notes sounds pleasant. One per phone. */
export const NOTES = [261.63, 293.66, 329.63, 392, 440, 523.25, 587.33, 659.25, 783.99, 880];

const PACE = [[620, 230, 4500], [580, 210, 4000], [540, 200, 4000], [500, 190, 3500], [460, 180, 3500], [420, 170, 3000]];
/** Flash, dark gap and time per tap. Rounds after the sixth keep its speed. */
export function memoryPace(round: number) {
  const [flashMs, gapMs, recallMs] = PACE[Math.min(Math.max(1, round), PACE.length) - 1];
  return { flashMs, gapMs, recallMs };
}

export function shuffled<T>(items: T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Room codes skip I, O, 0 and 1 because they are easy to misread. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 4;

export const normaliseCode = (raw: string) =>
  [...raw.toUpperCase()].filter((c) => CODE_ALPHABET.includes(c)).join('').slice(0, CODE_LENGTH);

/** Letters in any script, digits and single spaces; 12 characters at most. */
export const cleanName = (raw: unknown) =>
  [...String(raw ?? '').normalize('NFC').replace(/[^\p{L}\p{M}\p{N} ]/gu, '').replace(/ +/g, ' ').trim()]
    .slice(0, 12).join('').trim();
