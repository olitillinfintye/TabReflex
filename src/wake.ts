/** Keeps the screen on while at a table. Browsers only offer this on HTTPS (or localhost). */
export const wakeLockSupported = 'wakeLock' in navigator;

let wanted = false;
let lock: WakeLockSentinel | null = null;
let pending = false;

async function acquire() {
  if (!wanted || !wakeLockSupported || pending || (lock && !lock.released) || document.visibilityState !== 'visible') return;
  pending = true;
  try {
    lock = await navigator.wakeLock.request('screen');
  } catch {
    lock = null; // refused, e.g. in battery saver; tried again on the next touch
  } finally {
    pending = false;
  }
  if (!wanted) release();
}

function release() {
  void lock?.release().catch(() => {});
  lock = null;
}

export function keepAwake(on: boolean) {
  wanted = on;
  if (on) void acquire();
  else release();
}

document.addEventListener('visibilitychange', () => { void acquire(); });
window.addEventListener('pointerup', () => { void acquire(); }, { passive: true });

/** Hides the browser bars on Android, where a tap is enough to allow it. */
export function goFullscreen() {
  if (!/Android/i.test(navigator.userAgent) || document.fullscreenElement) return;
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
}
