import { useSyncExternalStore } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { IconId } from '../shared/icons.ts';
import { CODE_LENGTH, normaliseCode } from '../shared/rules.ts';
import type { Ack, ClientToServer, Config, PenaltyEvent, RoomSnapshot, ServerToClient, SpawnEvent } from '../shared/types.ts';
import { playBeep, playBoom, playPop, playWarn, setTickTurn, setTicking, vibrate } from './audio.ts';
import { keepAwake } from './wake.ts';

export interface LiveTarget extends SpawnEvent { startedAt: number }
export interface HitFlash { seq: number; iconId: IconId; ms: number }

export interface View {
  online: boolean;
  /** True while trying to get back to a saved seat, so the home screen does not flash up. */
  resuming: boolean;
  me: string | null;
  room: RoomSnapshot | null;
  targets: LiveTarget[];
  hit: HitFlash | null;
  penalty: PenaltyEvent | null;
  scoreEndsAt: number | null;
  toast: { id: number; text: string } | null;
  joinOrigin: string;
}

// ---------- seat memory (per tab, survives a reload) ----------

const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

const store = {
  get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => {
    try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch { /* private mode */ }
  },
};

const sessionId = store.get('tr.session') ?? randomId();
store.set('tr.session', sessionId);

/** Room code from a scanned link: /K7MP or ?room=K7MP. */
export const linkedCode = (() => {
  const raw = new URLSearchParams(location.search).get('room') ?? location.pathname.slice(1);
  const code = normaliseCode(raw);
  return raw.length === CODE_LENGTH && code.length === CODE_LENGTH ? code : '';
})();

let savedRoom = store.get('tr.room');
if (linkedCode && savedRoom && savedRoom !== linkedCode) savedRoom = null;

// ---------- store ----------

let view: View = {
  online: false, resuming: !!savedRoom, me: null, room: null, targets: [], hit: null, penalty: null, scoreEndsAt: null,
  toast: null, joinOrigin: location.origin,
};
const listeners = new Set<() => void>();
const handled = new Set<number>(); // spawns this phone already tapped
let lastHitAt = 0;
let toastId = 0;
let toastTimer: ReturnType<typeof setTimeout>;
let hitTimer: ReturnType<typeof setTimeout>;

function set(patch: Partial<View>) {
  view = { ...view, ...patch };
  const { room, me } = view;
  const playing = !!room && ['SPAWN_DELAY', 'ACTIVE_SPAWN', 'HIT_FEEDBACK'].includes(room.state);
  setTickTurn(room?.turn ?? 0);
  setTicking(playing && view.online && room.hostId === me);
  listeners.forEach((l) => l());
}

export const useGame = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => view);

export function toast(text: string) {
  clearTimeout(toastTimer);
  set({ toast: { id: ++toastId, text } });
  toastTimer = setTimeout(() => set({ toast: null }), 3200);
}

const live = (e: SpawnEvent): LiveTarget => ({ ...e, startedAt: performance.now() - e.elapsedMs });
const endsAt = (left: number | null) => (left === null ? null : performance.now() + left);

// ---------- socket ----------

/** True in builds made by Vercel, where the server may run as several copies and cuts sockets after 5 minutes. */
declare const __VERCEL__: boolean;
const MAX_TRIES = __VERCEL__ ? 5 : 1;
let resumeTries = 0;
let connectedAt = 0;

const socket: Socket<ServerToClient, ClientToServer> = io({
  transports: __VERCEL__ ? ['websocket'] : ['websocket', 'polling'], reconnectionDelay: 300, reconnectionDelayMax: 2000,
});

/** Opens a new connection, which may reach another copy of the server. */
const reconnect = () => { socket.disconnect().connect(); };

function forgetRoom() {
  resumeTries = 0;
  savedRoom = null;
  store.set('tr.room', null);
  keepAwake(false);
  history.replaceState(null, '', '/');
  set({ room: null, me: null, targets: [], hit: null, penalty: null, scoreEndsAt: null, resuming: false });
}

function seated(res: Ack<{ roomId: string; playerId: string }>) {
  if (!res.ok) return;
  savedRoom = res.roomId;
  resumeTries = 0;
  store.set('tr.room', res.roomId);
  history.replaceState(null, '', `/${res.roomId}`);
  keepAwake(true);
  set({ me: res.playerId, resuming: false });
}

socket.on('connect', () => {
  connectedAt = performance.now();
  set({ online: true });
  if (!savedRoom) return;
  socket.emit('room:join', { roomId: savedRoom, sessionId, name: '', resume: true }, (res) => {
    if (res.ok) return seated(res);
    if (res.code === 'NOT_FOUND' && ++resumeTries < MAX_TRIES) return reconnect();
    forgetRoom();
    toast(res.code === 'NOT_FOUND' ? 'That table has closed.' : res.error);
  });
});
socket.on('disconnect', () => set({ online: false, targets: [] }));

socket.on('room:state_sync', (room) => {
  const known = new Map(view.targets.map((t) => [t.sequenceId, t]));
  const fresh = room.state === 'LOBBY' || room.state === 'COUNTDOWN';
  if (fresh) handled.clear();
  set({
    room,
    targets: room.targets.filter((t) => !handled.has(t.sequenceId)).map((t) => known.get(t.sequenceId) ?? live(t)),
    scoreEndsAt: endsAt(room.timeLeftMs),
    ...(fresh && { hit: null, penalty: null }),
  });
});
socket.on('room:notice', (n) => toast(n.text));
socket.on('room:replaced', () => { forgetRoom(); toast('This seat was opened in another tab.'); });
socket.on('room:closed', () => { forgetRoom(); toast('The table closed after a long break.'); });
socket.on('net:ping', (cb) => cb());
socket.on('net:pings', (pings) => {
  if (!view.room) return;
  set({ room: { ...view.room, players: view.room.players.map((p) => ({ ...p, pingMs: pings[p.id] ?? null })) } });
});

// Renew an ageing connection between rounds, so that Vercel's limit does not cut it in the middle of one.
if (__VERCEL__) {
  const maxAge = 120_000 + Math.random() * 60_000; // spread out, so the phones do not all drop together
  setInterval(() => {
    const idle = view.room?.state === 'LOBBY' || view.room?.state === 'ROUND_OVER';
    if (idle && socket.connected && performance.now() - connectedAt > maxAge) reconnect();
  }, 1000);
}

const isHost = () => !!view.me && view.room?.hostId === view.me;

socket.on('game:countdown', ({ secondsRemaining }) => {
  if (!view.room) return;
  if (isHost()) playBeep(secondsRemaining === 1);
  keepAwake(true);
  set({ room: { ...view.room, state: 'COUNTDOWN', countdown: secondsRemaining } });
});

socket.on('game:spawn', (e) => {
  if (!view.room) return;
  set({
    room: { ...view.room, state: 'ACTIVE_SPAWN', turn: e.turn },
    targets: [...view.targets.filter((t) => t.sequenceId !== e.sequenceId), live(e)],
    penalty: null,
    hit: e.deviceId === view.me ? null : view.hit,
    scoreEndsAt: endsAt(e.timeLeftMs),
  });
});

socket.on('game:cancelled', ({ sequenceId }) => set({ targets: view.targets.filter((t) => t.sequenceId !== sequenceId) }));

socket.on('game:defused', (e) => {
  if (!view.room) return;
  set({
    targets: view.targets.filter((t) => t.sequenceId !== e.sequenceId),
    room: {
      ...view.room, turn: e.turn,
      players: view.room.players.map((p) => (p.id === e.playerId ? { ...p, score: p.score + e.points } : p)),
    },
  });
});

socket.on('game:penalty', (penalty) => {
  playWarn();
  vibrate([80]);
  set({ targets: [], hit: null, penalty });
});

socket.on('game:over', (result) => {
  if (!view.room) return;
  if (view.room.players.find((p) => p.id === view.me)?.inRound) {
    playBoom();
    vibrate([120, 40, 220]);
  }
  set({ targets: [], hit: null, penalty: null, scoreEndsAt: null, room: { ...view.room, state: 'ROUND_OVER', result } });
});

// A QR code pointing at "localhost" would be useless on another phone.
if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  fetch('/api/info').then((r) => r.json()).then((info: { joinOrigin: string | null }) => {
    if (info.joinOrigin) set({ joinOrigin: info.joinOrigin });
  }).catch(() => {});
}

// ---------- actions ----------

const complain = (res: Ack<object>) => { if (!res.ok) toast(res.error); };

export const actions = {
  create(name: string, done: () => void) {
    socket.emit('room:create', { sessionId, name }, (res) => { seated(res); complain(res); done(); });
  },
  join(roomId: string, name: string, done: () => void) {
    const attempt = (triesLeft: number) => {
      socket.emit('room:join', { roomId, sessionId, name }, (res) => {
        if (!res.ok && res.code === 'NOT_FOUND' && triesLeft > 1) {
          socket.once('connect', () => attempt(triesLeft - 1));
          return reconnect();
        }
        seated(res);
        complain(res);
        done();
      });
    };
    attempt(MAX_TRIES);
  },
  leave() { socket.emit('room:leave'); forgetRoom(); },
  selectIcon(iconId: IconId) { socket.emit('player:select_icon', { iconId }, complain); },
  setReady(ready: boolean) { socket.emit('player:toggle_ready', { ready }, complain); },
  setConfig(patch: Partial<Config>) { socket.emit('room:config', patch, complain); },
  start() { socket.emit('game:start', complain); },
  reset() { socket.emit('game:reset', complain); },

  /** A finger landed anywhere on this phone during play. */
  tap() {
    const { room, me, targets } = view;
    if (!room || !socket.connected) return;
    const mine = targets.find((t) => t.deviceId === me);
    const now = performance.now();
    if (!mine) {
      // Only strict mode cares about taps on dark phones.
      if (room.config.misTapPolicy === 'strict' && targets[0] && now - lastHitAt > 400) {
        socket.emit('game:tap', { sequenceId: targets[0].sequenceId });
      }
      return;
    }
    socket.emit('game:tap', { sequenceId: mine.sequenceId });
    handled.add(mine.sequenceId);
    lastHitAt = now;
    playPop();
    vibrate([35]);
    // Show the hit at once; the server still has the final word.
    const hit = { seq: mine.sequenceId, iconId: mine.iconId, ms: Math.round(now - mine.startedAt) };
    set({ targets: targets.filter((t) => t !== mine), hit });
    clearTimeout(hitTimer);
    hitTimer = setTimeout(() => { if (view.hit === hit) set({ hit: null }); }, 380);
  },
};
