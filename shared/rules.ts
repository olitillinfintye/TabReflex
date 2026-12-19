import type { Mode } from './types.ts';

export const MAX_PLAYERS = 10;
export const MIN_PLAYERS = 2;
export const START_LIVES = 3;
export const SCORE_ROUND_MS = 60_000;
export const CHAOS_AFTER_TURN = 10;
export const GRACE_MS = 120;
export const COUNTDOWN_FROM = 3;
export const HIGH_PING_MS = 150;

interface Curve { startMs: number; floorMs: number; decay: number }

export const CURVES: Record<Mode, Curve> = {
  bomb: { startMs: 2200, floorMs: 750, decay: 0.9 },
  lives: { startMs: 2200, floorMs: 750, decay: 0.9 },
  chaos: { startMs: 2200, floorMs: 750, decay: 0.9 },
  score: { startMs: 1700, floorMs: 1000, decay: 0.9 },
};

/** Fuse length shown to players on spawn n (1-based): floor + (start - floor) * decay^(n-1). */
export function fuseMs(mode: Mode, n: number): number {
  const c = CURVES[mode];
  return Math.round(c.floorMs + (c.startMs - c.floorMs) * c.decay ** (Math.max(1, n) - 1));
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
