import { useSyncExternalStore } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { IconId } from '../shared/icons.ts';
import { Room } from '../server/room.ts';
import { CODE_LENGTH, EXPIRE_MS, TAP_SLACK_MS, cleanName, normaliseCode } from '../shared/rules.ts';
import type { Ack, ClientToServer, Config, PenaltyEvent, RoomSnapshot, ServerToClient, SpawnEvent } from '../shared/types.ts';
import {
  playBeep, playBoom, playBuzzer, playFanfare, playGo, playNote, playPop, playWarn, playWhoosh, setTickTurn, setTicking, vibrate,
} from './audio.ts';
import { keepAwake } from './wake.ts';

export interface LiveTarget extends SpawnEvent { startedAt: number; expired?: boolean }

export interface View {
  online: boolean;
  /** True while trying to get back to a saved seat, so the home screen does not flash up. */
  resuming: boolean;
  me: string | null;
  room: RoomSnapshot | null;
  targets: LiveTarget[];
  /** Spawn just tapped on this phone, while its "Pow!" shows. */
  hit: number | null;
  penalty: PenaltyEvent | null;
  scoreEndsAt: number | null;
  /** Memory Match: this phone is lit, with a comic word when somebody tapped it. */
  flash: { id: number; word?: string } | null;
  /** Memory Match: set when this phone was tapped too early. */
  wait: number | null;
  recallEndsAt: number | null;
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

const loadName = () => { try { return localStorage.getItem('tr.name') ?? ''; } catch { return ''; } };
export const saveName = (n: string) => { try { localStorage.setItem('tr.name', n); } catch { /* private mode */ } };
export const savedName = loadName();

// ---------- store ----------

/** Solo practice: the real game rules running in this browser, with no server involved. */
let solo: Room | null = null;

let view: View = {
  online: false, resuming: !!savedRoom, me: null, room: null, targets: [], hit: null, penalty: null, scoreEndsAt: null,
  flash: null, wait: null, recallEndsAt: null, toast: null, joinOrigin: location.origin,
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
  setTicking(playing && (view.online || !!solo) && room.hostId === me);
  listeners.forEach((l) => l());
}

export const useGame = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => view);

export function toast(text: string) {
  clearTimeout(toastTimer);
  set({ toast: { id: ++toastId, text } });
  toastTimer = setTimeout(() => set({ toast: null }), 3200);
}

const live = (e: SpawnEvent): LiveTarget => ({ ...e, startedAt: performance.now() - e.elapsedMs });

/** When the finger landed. A busy phone may run our code a little later than that. */
const landed = (stamp?: number) => {
  const now = performance.now();
  return stamp !== undefined && stamp <= now && now - stamp < 1000 ? stamp : now;
};

let ringTimer: ReturnType<typeof setTimeout>;
/** When this phone's ring ends untapped, stop taking taps and tell the server nothing more is coming. */
function watchRing() {
  clearTimeout(ringTimer);
  const mine = view.targets.find((t) => t.deviceId === view.me && !t.expired);
  if (!mine) return;
  ringTimer = setTimeout(() => {
    if (!view.targets.includes(mine)) return;
    set({ targets: view.targets.map((t) => (t === mine ? { ...t, expired: true } : t)) });
    if (solo) solo.expired(mine.deviceId, mine.sequenceId);
    else socket.emit('game:expired', { sequenceId: mine.sequenceId });
  }, mine.startedAt + mine.limitMs + EXPIRE_MS - performance.now());
}

let recallTimer: ReturnType<typeof setTimeout>;
/** The same for a Memory step, on every phone in the round. */
function watchRecall() {
  clearTimeout(recallTimer);
  const { room, me, recallEndsAt } = view;
  if (!room?.memory || recallEndsAt === null || room.state !== 'PLAYER_RECALL') return;
  if (!room.players.find((p) => p.id === me)?.inRound) return;
  const { turnId, step } = room.memory;
  recallTimer = setTimeout(() => socket.emit('game:expired', { sequenceId: turnId, step }), recallEndsAt + EXPIRE_MS - performance.now());
}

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

const handlers: Partial<Record<keyof ServerToClient, (...args: never[]) => void>> = {};
/** Game events, whether they come from the server or from a solo table. */
function on<E extends 'room:state_sync' | 'room:notice' | `${'game' | 'memory'}:${string}` & keyof ServerToClient>(event: E, run: ServerToClient[E]) {
  handlers[event] = run as (...args: never[]) => void;
  socket.on(event, run as never);
}

/** Opens a new connection, which may reach another copy of the server. */
const reconnect = () => { socket.disconnect().connect(); };

function forgetRoom() {
  resumeTries = 0;
  savedRoom = null;
  store.set('tr.room', null);
  keepAwake(false);
  history.replaceState(null, '', '/');
  set({ room: null, me: null, targets: [], hit: null, penalty: null, scoreEndsAt: null, resuming: false });
  dark();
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
socket.on('disconnect', () => set(solo ? { online: false } : { online: false, targets: [] }));

on('room:state_sync', (room) => {
  const known = new Map(view.targets.map((t) => [t.sequenceId, t]));
  const fresh = room.state === 'LOBBY' || room.state === 'COUNTDOWN';
  if (fresh) handled.clear();
  set({
    room,
    targets: room.targets.filter((t) => !handled.has(t.sequenceId)).map((t) => known.get(t.sequenceId) ?? live(t)),
    scoreEndsAt: endsAt(room.timeLeftMs),
    recallEndsAt: endsAt(room.memory?.recallLeftMs ?? null),
    ...(fresh && { hit: null, penalty: null }),
  });
  watchRing();
  watchRecall();
});
// ---------- Memory Match ----------

/** Flashes of one phone are kept apart even if a slow network squeezes the gap between them. */
const MIN_DARK_MS = 90;
/** One finger can bounce on the glass. A deliberate second tap takes longer than this. */
const BOUNCE_MS = 140;
const ARM_MS = 400;
let flashId = 0;
let flashOnTimer: ReturnType<typeof setTimeout>;
let flashOffTimer: ReturnType<typeof setTimeout>;
let waitTimer: ReturnType<typeof setTimeout>;
let litUntil = 0;
let lastMemoryTap = 0;
let recallOpensAt = 0;
/** Taps already shown on this phone that the server has not confirmed yet. */
let unconfirmed = 0;

function dark() {
  clearTimeout(flashOnTimer);
  clearTimeout(flashOffTimer);
  litUntil = 0;
  unconfirmed = 0;
  set({ flash: null, wait: null });
}

function lightUp(ms: number, word?: string) {
  clearTimeout(flashOnTimer);
  const on = () => {
    const hz = view.room?.memory?.notes[view.me ?? ''];
    if (hz) playNote(hz, ms);
    litUntil = performance.now() + ms;
    set({ flash: { id: ++flashId, word }, wait: null });
    clearTimeout(flashOffTimer);
    flashOffTimer = setTimeout(() => set({ flash: null }), ms);
  };
  const delay = word || !litUntil ? 0 : litUntil + MIN_DARK_MS - performance.now();
  if (delay > 0) {
    clearTimeout(flashOffTimer);
    set({ flash: null });
    flashOnTimer = setTimeout(on, Math.min(delay, MIN_DARK_MS));
  } else on();
}

const currentTurn = (turnId: number) => view.room?.memory?.turnId === turnId;

on('memory:turn_announce', () => { dark(); if (isHost()) playWhoosh(); });
on('memory:playback_step', (e) => { if (currentTurn(e.turnId) && e.deviceId === view.me) lightUp(e.flashMs); });
on('memory:recall_start', () => {
  dark();
  recallOpensAt = performance.now() + ARM_MS;
  if (isHost()) playGo();
});
on('memory:step_hit', (e) => {
  const { room, me } = view;
  if (!room?.memory || !currentTurn(e.turnId)) return;
  set({
    room: { ...room, memory: { ...room.memory, step: e.step } },
    recallEndsAt: room.memory.recallMs === null || e.step === room.memory.length ? null : performance.now() + room.memory.recallMs,
  });
  watchRecall();
  if (e.deviceId !== me) return;
  if (unconfirmed) unconfirmed--;
  else lightUp(280, 'Nice!');
});
on('memory:turn_result', (r) => {
  dark();
  if (r.outcome === 'SUCCESS') playFanfare();
  else { playBuzzer(); vibrate([120, 40, 180]); }
});

on('room:notice', (n) => toast(n.text));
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
    // Memory matches can outlast the limit, so the pause after each turn counts as idle too.
    const idle = ['LOBBY', 'ROUND_OVER', 'TURN_SUCCESS', 'TURN_MISS'].includes(view.room?.state ?? '');
    if (idle && socket.connected && performance.now() - connectedAt > maxAge) reconnect();
  }, 1000);
}

const isHost = () => !!view.me && view.room?.hostId === view.me;

on('game:countdown', ({ secondsRemaining }) => {
  if (!view.room) return;
  if (isHost()) playBeep(secondsRemaining === 1);
  keepAwake(true);
  set({ room: { ...view.room, state: 'COUNTDOWN', countdown: secondsRemaining } });
});

on('game:spawn', (e) => {
  if (!view.room) return;
  set({
    room: { ...view.room, state: 'ACTIVE_SPAWN', turn: e.turn },
    targets: [...view.targets.filter((t) => t.sequenceId !== e.sequenceId), live(e)],
    penalty: null,
    hit: e.deviceId === view.me ? null : view.hit,
    scoreEndsAt: endsAt(e.timeLeftMs),
  });
  watchRing();
});

on('game:cancelled', ({ sequenceId }) => set({ targets: view.targets.filter((t) => t.sequenceId !== sequenceId) }));

on('game:defused', (e) => {
  if (!view.room) return;
  set({
    targets: view.targets.filter((t) => t.sequenceId !== e.sequenceId),
    room: {
      ...view.room, turn: e.turn,
      players: view.room.players.map((p) => (p.id === e.playerId ? { ...p, score: p.score + e.points } : p)),
    },
  });
});

on('game:penalty', (penalty) => {
  playWarn();
  vibrate([80]);
  set({ targets: [], hit: null, penalty });
});

on('game:over', (result) => {
  if (!view.room) return;
  if (view.room.players.find((p) => p.id === view.me)?.inRound) {
    if (result.memory) playFanfare();
    else { playBoom(); vibrate([120, 40, 220]); }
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
/** Actions need a live seat; in solo practice they go straight to the local table. */
const local = (run: (room: Room, me: string) => Ack) => {
  if (!solo || !view.me) return false;
  complain(run(solo, view.me));
  return true;
};

export const actions = {
  solo() {
    solo = new Room('', (event, ...args) => handlers[event]?.(...(args as never[])), Math.random, 1);
    const res = solo.join('solo', 'solo', cleanName(loadName()));
    if (!res.ok) return;
    solo.selectIcon(res.player.id, 'bolt');
    keepAwake(true);
    set({ me: res.player.id });
  },
  create(done: () => void) {
    socket.emit('room:create', { sessionId, name: loadName() }, (res) => { seated(res); complain(res); done(); });
  },
  join(roomId: string, done: () => void) {
    const attempt = (triesLeft: number) => {
      socket.emit('room:join', { roomId, sessionId, name: loadName() }, (res) => {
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
  leave() {
    if (solo) {
      solo.dispose();
      solo = null;
    } else socket.emit('room:leave');
    forgetRoom();
  },
  selectIcon(iconId: IconId) {
    if (!local((r, me) => r.selectIcon(me, iconId))) socket.emit('player:select_icon', { iconId }, complain);
  },
  setReady(ready: boolean, name?: string) { socket.emit('player:toggle_ready', { ready, name }, complain); },
  setConfig(patch: Partial<Config>) {
    // Show the choice at once, so two quick picks on a slow connection build on each other.
    const before = view.room?.config;
    if (view.room) set({ room: { ...view.room, config: { ...view.room.config, ...patch } } });
    socket.emit('room:config', patch, (res) => {
      complain(res);
      if (!res.ok && before && view.room) set({ room: { ...view.room, config: before } });
    });
  },
  start() {
    if (!local((r, me) => { r.setReady(me, true); return r.start(me); })) socket.emit('game:start', complain);
  },
  reset() {
    if (!local((r, me) => { r.reset(me); return r.setReady(me, false); })) socket.emit('game:reset', complain);
  },

  /** Starts the other game straight from the results, without anyone joining again. */
  switchGame(game: Config['game']) {
    actions.setConfig({ game });
    actions.start();
  },

  tapMemory(stamp?: number) {
    const { room, me, recallEndsAt } = view;
    if (!room?.memory || !me || !socket.connected) return;
    const now = landed(stamp);
    if (now - lastMemoryTap < BOUNCE_MS) return;
    lastMemoryTap = now;
    const early = room.state === 'PATTERN_PLAYBACK' || (room.state === 'PLAYER_RECALL' && now < recallOpensAt);
    if (early) {
      set({ wait: now });
      clearTimeout(waitTimer);
      waitTimer = setTimeout(() => set({ wait: null }), 450);
      return;
    }
    if (room.state !== 'PLAYER_RECALL' || room.memory.step >= room.memory.length) return;
    const left = recallEndsAt === null ? undefined : recallEndsAt - now;
    if (left !== undefined && left < -TAP_SLACK_MS) return; // time is up on this phone
    unconfirmed++;
    vibrate([35]);
    lightUp(280, ['Zap!', 'Pop!', 'Nice!'][flashId % 3]);
    socket.emit('game:tap', { sequenceId: room.memory.turnId, step: room.memory.step, left });
  },

  /** A finger landed anywhere on this phone during play. */
  tap(stamp?: number) {
    const { room, me, targets } = view;
    if (!room || !me || (!solo && !socket.connected)) return;
    const mine = targets.find((t) => t.deviceId === me);
    const now = landed(stamp);
    if (!mine) {
      // Only strict mode cares about taps on dark phones.
      if (room.config.misTapPolicy === 'strict' && targets[0] && now - lastHitAt > 400) {
        socket.emit('game:tap', { sequenceId: targets[0].sequenceId });
      }
      return;
    }
    const at = now - mine.startedAt;
    if (mine.expired || at > mine.limitMs + TAP_SLACK_MS) return; // too late: never cheer for a tap that cannot count
    handled.add(mine.sequenceId);
    lastHitAt = now;
    playPop();
    vibrate([35]);
    // Show the hit at once; the server still has the final word.
    const hit = mine.sequenceId;
    set({ targets: targets.filter((t) => t !== mine), hit });
    if (solo) solo.tap(me, hit, { at });
    else socket.emit('game:tap', { sequenceId: hit, at });
    clearTimeout(hitTimer);
    hitTimer = setTimeout(() => { if (view.hit === hit) set({ hit: null }); }, 280);
  },
};
