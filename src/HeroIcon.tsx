import type { ReactNode } from 'react';
import type { IconId } from '../shared/icons.ts';

const INK = '#0b0b12';

const starPoints = (n: number, outer: number, inner: number, cx = 50, cy = 50) =>
  Array.from({ length: n * 2 }, (_, i) => {
    const r = i % 2 ? inner : outer;
    const a = (Math.PI * i) / n - Math.PI / 2;
    return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
  }).join(' ');

const LOBE = 'M50 50C37 40 26 31 28 18 30 7 44 5 50 15 56 5 70 7 72 18 74 31 63 40 50 50Z';

/** `shape` is the silhouette, drawn three times (sticker edge, ink, fill). `detail` sits on top. */
const ART: Record<IconId, { fill: string; shape: ReactNode; detail: ReactNode }> = {
  bolt: {
    fill: '#8fdcff',
    shape: <path d="M56 6 20 56h24L34 95 82 40H56L72 6Z" />,
    detail: <path d="M60 12 32 50h10l22-38Z" fill="#fff" stroke="none" />,
  },
  flame: {
    fill: '#f0401c',
    shape: <path d="M52 4c3 19 29 31 30 58 0 21-14 34-32 34S18 83 18 63c0-15 9-21 11-36 8 4 12 10 13 17 9-10 12-24 10-40Z" />,
    detail: (
      <>
        <path d="M53 34c2 13 17 19 17 37 0 13-9 20-20 20s-20-7-20-20c0-9 6-12 8-21 5 2 7 5 8 9 6-7 8-15 7-25Z" fill="#ff9d1e" stroke="none" />
        <path d="M51 56c1 8 9 11 9 21 0 8-5 12-10 12s-11-4-11-12c0-6 4-8 5-13 3 1 4 3 4 5 3-4 4-8 3-13Z" fill="#ffe45c" stroke="none" />
      </>
    ),
  },
  star: {
    fill: '#fff04d',
    shape: <polygon points={starPoints(5, 47, 22, 50, 53)} />,
    detail: <polygon points={starPoints(5, 25, 12, 50, 53)} fill="#fffbd0" stroke="none" />,
  },
  crown: {
    fill: '#ffd02e',
    shape: (
      <path d="M14 84 6 32a6 6 0 1 1 7-3l18 18 14-27a7 7 0 1 1 10 0l14 27 18-18a6 6 0 1 1 7 3l-8 52Z" />
    ),
    detail: (
      <>
        <path d="M13 70h74l-2 14H15Z" fill="#f59a0b" stroke={INK} strokeWidth="3.5" />
        <path d="m50 40 7 11-7 11-7-11Z" fill="#ef3340" stroke={INK} strokeWidth="3" />
        <path d="m14 40 3 22" stroke="#fff6b8" strokeWidth="4" strokeLinecap="round" />
      </>
    ),
  },
  heart: {
    fill: '#ff4d5e',
    shape: <path d="M50 92C20 68 5 52 5 33 5 18 16 8 29 8c10 0 17 6 21 14C54 14 61 8 71 8c13 0 24 10 24 25 0 19-15 35-45 59Z" />,
    detail: (
      <>
        <path d="M18 34c0-9 5-14 12-14" stroke="#fff" strokeWidth="7" strokeLinecap="round" fill="none" />
        <path d="M50 82c22-18 34-31 35-47 4 20-12 34-35 53Z" fill="#b3122f" stroke="none" />
      </>
    ),
  },
  paw: {
    fill: '#5fe0d3',
    shape: (
      <>
        <path d="M50 48c15 0 28 17 28 30 0 10-8 14-15 13-5-1-8-3-13-3s-8 2-13 3c-7 1-15-3-15-13 0-13 13-30 28-30Z" />
        <ellipse cx="14" cy="45" rx="10" ry="14" transform="rotate(-24 14 45)" />
        <ellipse cx="36" cy="22" rx="11" ry="16" transform="rotate(-7 36 22)" />
        <ellipse cx="64" cy="22" rx="11" ry="16" transform="rotate(7 64 22)" />
        <ellipse cx="86" cy="45" rx="10" ry="14" transform="rotate(24 86 45)" />
      </>
    ),
    detail: (
      <g fill="#e4fffb" stroke="none">
        <ellipse cx="33" cy="16" rx="4" ry="6" />
        <ellipse cx="61" cy="16" rx="4" ry="6" />
        <ellipse cx="42" cy="60" rx="8" ry="5" transform="rotate(-30 42 60)" />
      </g>
    ),
  },
  diamond: {
    fill: '#ff9be0',
    shape: <path d="M24 12h52l21 27-47 54L3 39Z" />,
    detail: (
      <>
        <path d="M24 12 34 39 50 12Z" fill="#fff" stroke="none" />
        <path d="m66 39 31 0-47 54Z" fill="#e14bb4" stroke="none" />
        <path d="M3 39h94M24 12l10 27 16-27 16 27 10-27M34 39l16 54 16-54" fill="none" stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
      </>
    ),
  },
  skull: {
    fill: '#fff8e7',
    shape: <path d="M50 5C23 5 7 22 7 46c0 14 7 22 18 27l2 15c0 4 3 6 6 6h34c3 0 6-2 6-6l2-15c11-5 18-13 18-27C93 22 77 5 50 5Z" />,
    detail: (
      <g fill={INK} stroke="none">
        <ellipse cx="31" cy="48" rx="12" ry="13" />
        <ellipse cx="69" cy="48" rx="12" ry="13" />
        <path d="m50 58 7 13H43Z" />
        <path d="M40 78v16M50 78v16M60 78v16" stroke={INK} strokeWidth="4" strokeLinecap="round" />
      </g>
    ),
  },
  clover: {
    fill: '#86f25f',
    shape: <>{[0, 90, 180, 270].map((r) => <path key={r} d={LOBE} transform={`rotate(${r} 50 50)`} />)}</>,
    detail: (
      <>
        {[0, 90, 180, 270].map((r) => (
          <path key={r} d="M50 46V24" transform={`rotate(${r} 50 50)`} stroke="#14803a" strokeWidth="4" strokeLinecap="round" />
        ))}
        <circle cx="50" cy="50" r="6" fill="#14803a" stroke="none" />
      </>
    ),
  },
  sun: {
    fill: '#ffb31f',
    shape: <polygon points={starPoints(12, 48, 33)} />,
    detail: (
      <>
        <circle cx="50" cy="50" r="25" fill="#fff04d" stroke={INK} strokeWidth="4" />
        <path d="M36 46a15 15 0 0 1 12-11" stroke="#fff" strokeWidth="5" strokeLinecap="round" fill="none" />
      </>
    ),
  },
};

export function HeroIcon({ id, sticker = false, className }: { id: IconId; sticker?: boolean; className?: string }) {
  const { fill, shape, detail } = ART[id];
  return (
    <svg viewBox="-9 -9 118 118" className={className} aria-hidden="true">
      <g strokeLinejoin="round">
        {sticker && <g fill="#fffdf2" stroke="#fffdf2" strokeWidth="17">{shape}</g>}
        <g fill={INK} stroke={INK} strokeWidth="9">{shape}</g>
        <g fill={fill}>{shape}</g>
        {detail}
      </g>
    </svg>
  );
}
