/** All sounds are synthesised, so there is nothing to download and no playback lag. */
let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;

const load = () => { try { return localStorage.getItem('tr.sound') === 'off'; } catch { return false; } };
export let muted = load();
export function setMuted(on: boolean) {
  muted = on;
  try { localStorage.setItem('tr.sound', on ? 'off' : 'on'); } catch { /* private mode */ }
}

function ready(): AudioContext | null {
  return ctx?.state === 'running' && !muted ? ctx : null;
}

/** Browsers keep audio muted until a real touch. Safe to call on every gesture. */
export function unlockAudio() {
  if (!ctx) {
    if (!('AudioContext' in window)) return;
    ctx = new AudioContext({ latencyHint: 'interactive' });
    noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state !== 'running') void ctx.resume().catch(() => {});
}

for (const ev of ['pointerup', 'touchend', 'click', 'keydown']) {
  window.addEventListener(ev, unlockAudio, { capture: true, passive: true });
}

function tone(type: OscillatorType, from: number, to: number, at: number, dur: number, vol: number) {
  const c = ctx!;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(from, at);
  o.frequency.exponentialRampToValueAtTime(to, at + dur);
  g.gain.setValueAtTime(vol, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(c.destination);
  o.start(at);
  o.stop(at + dur);
}

function hiss(at: number, dur: number, vol: number, from: number, to: number) {
  const c = ctx!;
  const s = c.createBufferSource();
  const f = c.createBiquadFilter();
  const g = c.createGain();
  s.buffer = noise;
  f.type = 'lowpass';
  f.frequency.setValueAtTime(from, at);
  f.frequency.exponentialRampToValueAtTime(to, at + dur);
  g.gain.setValueAtTime(vol, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  s.connect(f).connect(g).connect(c.destination);
  s.start(at);
  s.stop(at + dur);
}

const sfx = (play: (now: number) => void) => () => { const c = ready(); if (c) play(c.currentTime); };

export const playBeep = (last: boolean) => sfx((t) => tone('square', last ? 1040 : 620, last ? 1040 : 620, t, last ? 0.3 : 0.14, 0.16))();
export const playClick = sfx((t) => tone('triangle', 370, 650, t, 0.085, 0.22));
export const playPop = sfx((t) => {
  hiss(t, 0.06, 0.35, 6000, 900);
  tone('triangle', 520, 1250, t, 0.09, 0.5);
  tone('sine', 1570, 1570, t + 0.07, 0.22, 0.28);
});
export const playWarn = sfx((t) => {
  tone('sawtooth', 210, 120, t, 0.18, 0.3);
  tone('sawtooth', 180, 80, t + 0.2, 0.28, 0.3);
});
export const playBoom = sfx((t) => {
  hiss(t, 1.7, 0.95, 5200, 60);
  tone('sine', 150, 28, t, 1.1, 0.9);
  tone('square', 90, 30, t, 0.35, 0.3);
});

/** One phone's own note in Memory Match. Ends before the flash does, so a repeat is heard as two hits. */
export function playNote(hz: number, flashMs: number) {
  const c = ready();
  if (!c) return;
  const t = c.currentTime;
  const end = t + Math.max(0.12, (flashMs - 60) / 1000);
  for (const [type, freq, vol] of [['triangle', hz, 0.36], ['sine', hz * 2, 0.09]] as const) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.015); // a soft start avoids a speaker click
    g.gain.setValueAtTime(vol, t + (end - t) * 0.7);
    g.gain.exponentialRampToValueAtTime(0.001, end);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(end);
  }
}
export const playWhoosh = sfx((t) => { hiss(t, 0.35, 0.3, 500, 5000); tone('triangle', 392, 784, t + 0.12, 0.3, 0.25); });
export const playGo = sfx((t) => { tone('triangle', 880, 880, t, 0.1, 0.3); tone('triangle', 1320, 1320, t + 0.11, 0.18, 0.3); });
export const playFanfare = sfx((t) => [523.25, 659.25, 783.99, 1046.5].forEach((hz, i) => tone('triangle', hz, hz, t + i * 0.11, i === 3 ? 0.6 : 0.2, 0.32)));
export const playBuzzer = sfx((t) => { tone('sawtooth', 190, 130, t, 0.25, 0.3); tone('sawtooth', 130, 55, t + 0.28, 0.5, 0.32); });

// Ticking runs on the host phone only: several phones ticking together would echo.
let tickTimer: ReturnType<typeof setInterval> | undefined;
let nextTick = 0;
let tickNo = 0;
let tickTurn = 0;

export function setTickTurn(turn: number) { tickTurn = turn; }

export function setTicking(on: boolean) {
  if (!on) {
    clearInterval(tickTimer);
    tickTimer = undefined;
    return;
  }
  if (tickTimer) return;
  nextTick = 0;
  // Ticks are queued slightly ahead on the audio clock, so busy frames never make them stumble.
  tickTimer = setInterval(() => {
    const c = ready();
    if (!c) return;
    if (nextTick < c.currentTime) nextTick = c.currentTime + 0.05;
    while (nextTick < c.currentTime + 0.15) {
      const high = tickNo++ % 2 === 0;
      tone('square', high ? 1500 : 1050, high ? 900 : 650, nextTick, 0.035, 0.13);
      nextTick += 60 / Math.min(300, 130 + tickTurn * 7);
    }
  }, 40);
}

export function vibrate(pattern: number[]) {
  if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
}
