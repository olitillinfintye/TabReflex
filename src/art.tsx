import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

const INK = '#0b0b12';

/** Spiky comic burst outline. Deterministic, so it never changes between renders. */
export function burstPath(w: number, h: number, spikes: number, depth: number, seed = 1) {
  const wobble = (i: number) => Math.abs(Math.sin(i * 12.9898 * seed) * 43758.5453) % 1;
  const pts = Array.from({ length: spikes * 2 }, (_, i) => {
    const a = (Math.PI * i) / spikes - Math.PI / 2;
    const r = i % 2 ? 1 - depth - 0.06 * wobble(i) : 1 - 0.14 * wobble(i);
    return `${(w / 2 + (w / 2) * r * Math.cos(a)).toFixed(1)} ${(h / 2 + (h / 2) * r * Math.sin(a)).toFixed(1)}`;
  });
  return `M${pts.join('L')}Z`;
}

/** Content sitting on a burst that stretches to fit it. */
export function Burst({
  children, fill = '#fff8e7', spikes = 18, depth = 0.2, seed = 1, className = '', style,
}: {
  children?: ReactNode; fill?: string; spikes?: number; depth?: number; seed?: number; className?: string; style?: CSSProperties;
}) {
  const d = burstPath(200, 100, spikes, depth, seed);
  return (
    <span className={`burst ${className}`} style={style}>
      <svg viewBox="-3 -3 206 106" preserveAspectRatio="none" aria-hidden="true">
        <path d={d} fill={INK} stroke={INK} strokeWidth="5" vectorEffect="non-scaling-stroke" transform="translate(2 2.5)" strokeLinejoin="round" />
        <path d={d} fill={fill} stroke={INK} strokeWidth="3.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <span className="burst-in">{children}</span>
    </span>
  );
}

const SEGMENTS = 64;
const R = 45;

/**
 * Rope fuse that burns around the icon. Position comes from elapsed time, not frame count,
 * so a phone in low-power mode still finishes together with the server.
 */
export function FuseRing({ startedAt, durationMs }: { startedAt: number; durationMs: number }) {
  const rope = useRef<SVGGElement>(null);
  const spark = useRef<SVGGElement>(null);

  useEffect(() => {
    let raf = 0;
    const segs = rope.current!.children;
    let hidden = 0;
    const frame = () => {
      const t = Math.min(1, Math.max(0, (performance.now() - startedAt) / durationMs));
      const burnt = Math.floor(t * SEGMENTS);
      while (hidden < burnt) (segs[hidden++] as SVGElement).style.opacity = '0.13';
      spark.current!.setAttribute('transform', `rotate(${t * 360} 50 50)`);
      if (t < 1) raf = requestAnimationFrame(frame);
    };
    frame();
    return () => cancelAnimationFrame(raf);
  }, [startedAt, durationMs]);

  return (
    <svg className="fuse" viewBox="-6 -6 112 112" aria-hidden="true">
      <g ref={rope}>
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <g key={i} transform={`rotate(${((i + 0.5) * 360) / SEGMENTS} 50 50)`}>
            <rect x={47.2} y={50 - R - 2.6} width="5.6" height="5.2" rx="1.6" fill={i % 2 ? '#c98f4e' : '#f0c683'} stroke={INK} strokeWidth="1" transform={`rotate(24 50 ${50 - R})`} />
          </g>
        ))}
      </g>
      <g ref={spark}>
        <g transform={`translate(50 ${50 - R})`}>
          <g className="spark">
            <path d={burstPath(26, 26, 10, 0.55, 3)} transform="translate(-13 -13)" fill="#ff5a1f" stroke={INK} strokeWidth="1" />
            <path d={burstPath(16, 16, 8, 0.5, 5)} transform="translate(-8 -8)" fill="#ffe45c" />
            <circle r="2.6" fill="#fff" />
          </g>
        </g>
      </g>
    </svg>
  );
}

const Puff = ({ x, y, s }: { x: number; y: number; s: number }) => (
  <g transform={`translate(${x} ${y}) scale(${s})`}>
    <g fill={INK} stroke={INK} strokeWidth="5"><circle r="10" /><circle cx="12" cy="4" r="8" /><circle cx="-11" cy="5" r="8" /><circle cx="2" cy="10" r="9" /></g>
    <g fill="#f6ead2"><circle r="10" /><circle cx="12" cy="4" r="8" /><circle cx="-11" cy="5" r="8" /><circle cx="2" cy="10" r="9" /></g>
    <path d="M-12 9q12 11 25 1" stroke="#cdb894" strokeWidth="4" fill="none" strokeLinecap="round" />
  </g>
);

export const Explosion = () => (
  <svg className="explosion" viewBox="0 0 200 200" aria-hidden="true">
    <path d={burstPath(200, 200, 20, 0.3, 2)} fill="#c81e1e" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
    <path d={burstPath(166, 166, 17, 0.28, 4)} transform="translate(17 17)" fill="#ff6a13" stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
    <path d={burstPath(134, 134, 15, 0.25, 6)} transform="translate(33 33)" fill="#ffc928" stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
    <path d={burstPath(100, 100, 13, 0.22, 8)} transform="translate(50 50)" fill="#fff3b0" />
    <Puff x={26} y={44} s={1} /><Puff x={172} y={56} s={1.1} /><Puff x={30} y={158} s={1.1} /><Puff x={176} y={150} s={0.8} />
  </svg>
);

/** Two rough brush strokes. */
export const BrushX = () => (
  <svg className="brush-x" viewBox="0 0 100 100" aria-hidden="true">
    {['M7 10 12 5 52 44 95 88 90 91 92 95 85 94 46 55 10 18Z', 'M94 9 87 5 47 46 6 88 10 90 8 95 16 93 55 54 91 16Z'].map((d) => (
      <path key={d} d={d} fill={INK} stroke="#fffdf2" strokeWidth="3" strokeLinejoin="round" paintOrder="stroke" />
    ))}
  </svg>
);

export const Eyes = () => (
  <svg className="eyes" viewBox="0 0 140 46" aria-hidden="true">
    <path d="M4 6q26 10 52 22Q50 42 32 42 8 42 4 6Z" fill="#fff8e7" />
    <path d="M136 6q-26 10-52 22 6 14 24 14 24 0 28-36Z" fill="#fff8e7" />
    <circle cx="36" cy="30" r="7" fill="#090d16" /><circle cx="104" cy="30" r="7" fill="#090d16" />
  </svg>
);

export const Dynamite = () => (
  <svg className="dynamite" viewBox="0 0 300 130" aria-hidden="true">
    <path d="M76 66C120 10 150 100 196 74 222 60 224 46 246 42" fill="none" stroke={INK} strokeWidth="13" strokeLinecap="round" />
    <path d="M76 66C120 10 150 100 196 74 222 60 224 46 246 42" fill="none" stroke="#e0ac68" strokeWidth="7" strokeLinecap="round" />
    <path d="M76 66C120 10 150 100 196 74 222 60 224 46 246 42" fill="none" stroke="#9a6231" strokeWidth="7" strokeDasharray="3 8" />
    <g transform="rotate(-24 40 88)">
      <rect x="-30" y="66" width="112" height="44" rx="6" fill="#e0312c" stroke={INK} strokeWidth="5" />
      <path d="M-26 74h104" stroke="#ff8a7a" strokeWidth="7" />
      <path d="M62 66v44" stroke={INK} strokeWidth="4" />
    </g>
    <g transform="translate(250 40)"><g className="spark">
      <path d={burstPath(80, 80, 11, 0.5, 3)} transform="translate(-40 -40)" fill="#ff5a1f" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
      <path d={burstPath(50, 50, 9, 0.45, 5)} transform="translate(-25 -25)" fill="#ffe45c" />
      <circle r="8" fill="#fff" />
    </g></g>
  </svg>
);

/** Slanted navy comic panels behind the home screen and lobby. */
export const Panels = () => (
  <svg className="panels" viewBox="0 0 400 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <pattern id="dots" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
        <circle cx="4.5" cy="4.5" r="2" fill="#0d1a30" />
      </pattern>
    </defs>
    <rect width="400" height="800" fill="#3f7594" />
    {[
      ['M-5-5H210L180 190-5 220Z', '#1d3557'], ['M222-5H405V160L192 189Z', '#24466b'],
      ['M-5 232 405 172V420L-5 372Z', '#2a5878'], ['M-5 384 196 407 170 640-5 612Z', '#24466b'],
      ['M208 409 405 432V676L182 642Z', '#1d3557'], ['M-5 624 405 688V805H-5Z', '#24466b'],
    ].map(([d, fill]) => (
      <g key={d} stroke={INK} strokeWidth="3"><path d={d} fill={fill} /><path d={d} fill="url(#dots)" opacity=".55" /></g>
    ))}
  </svg>
);
