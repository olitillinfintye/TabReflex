import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryGame } from '../server/memory.ts';
import { Room } from '../server/room.ts';
import { ICONS } from '../shared/icons.ts';
import { EXPIRE_MS } from '../shared/rules.ts';
import type { Config, SpawnEvent } from '../shared/types.ts';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** Round trip in ms, and the chance and size of a one-way spike. */
interface Net { ping: number; spike?: number; chance?: number }
const NETS: [string, Net][] = [
  ['50 ms', { ping: 50 }], ['150 ms', { ping: 150 }], ['300 ms', { ping: 300 }], ['500 ms', { ping: 500 }],
  ['80 ms with 350 ms spikes', { ping: 80, spike: 350, chance: 0.25 }],
];

/** A table whose phones sit behind slow links. Like a real connection, each link keeps its messages in order. */
function slowTable(n: number, net: (i: number) => Net, config: Partial<Config>) {
  const ids: string[] = [];
  const free: Record<string, number> = {};
  const send = (way: string, link: Net, run: () => void) => {
    const spike = link.spike && Math.random() < link.chance! ? link.spike : 0;
    const at = Math.max(Date.now() + link.ping / 2 + spike, free[way] ?? 0);
    free[way] = at;
    setTimeout(run, at - Date.now());
  };
  const phones: ((event: string, data: any) => void)[] = [];
  const room = new Room('K7MP', (event, ...[data]) => {
    const copy = structuredClone(data);
    phones.forEach((listen, i) => send(`down${i}`, net(i), () => listen(event, copy)));
  });
  for (let i = 0; i < n; i++) {
    const res = room.join(`session-${i}`, `sock-${i}`, '');
    if (!res.ok) throw new Error(res.error);
    ids.push(res.player.id);
    room.selectIcon(ids[i], ICONS[i].id);
    room.setReady(ids[i], true);
    for (let k = 0; k < 5; k++) room.setPing(ids[i], net(i).ping);
  }
  room.setConfig(ids[0], config);
  return { room, ids, phones, up: (i: number, run: () => void) => send(`up${i}`, net(i), run) };
}

describe.each(NETS)('reflex at %s', (_, net) => {
  it('counts every tap made in the last moment of the ring', () => {
    const { room, ids, phones, up } = slowTable(4, () => net, { modes: ['bomb'] });
    ids.forEach((id, i) => phones.push((event, e: SpawnEvent) => {
      if (event !== 'game:spawn' || e.deviceId !== id) return;
      const at = e.limitMs - Math.random() * 20;
      setTimeout(() => up(i, () => room.tap(id, e.sequenceId, { at })), at);
    }));
    room.start(ids[0]);
    vi.advanceTimersByTime(120_000);
    expect(room.state).not.toBe('ROUND_OVER');
    expect(room.turn).toBeGreaterThan(40);
    room.dispose();
  });

  it('still catches a real miss, about one trip after the ring ends', () => {
    const { room, ids, phones, up } = slowTable(4, () => net, { modes: ['bomb'] });
    let spawned = 0;
    ids.forEach((id, i) => phones.push((event, e: SpawnEvent) => {
      if (event !== 'game:spawn' || e.deviceId !== id) return;
      spawned = room.targets[0].spawnedAt;
      setTimeout(() => up(i, () => room.expired(id, e.sequenceId)), e.limitMs + EXPIRE_MS);
    }));
    room.start(ids[0]);
    while (room.state !== 'ROUND_OVER') vi.advanceTimersByTime(1);
    const wait = Date.now() - spawned - 2200;
    expect(wait).toBeGreaterThanOrEqual(EXPIRE_MS + net.ping);
    expect(wait).toBeLessThanOrEqual(EXPIRE_MS + net.ping + 2 * (net.spike ?? 0) + 2);
  });
});

/** Player taps as their own phone shows them; every phone keeps its own timer, as src/game.ts does. */
function memoryTable(net: (i: number) => Net, pace: (allowed: number) => number) {
  const t = slowTable(4, net, { game: 'memory', memoryMode: 'marathon', memoryRounds: 3 });
  const { room, ids, phones, up } = t;
  const view = ids.map(() => ({ turn: 0, step: 0, ends: 0 }));
  let expiry: NodeJS.Timeout[] = [];
  const watch = (i: number) => {
    clearTimeout(expiry[i]);
    const { turn, step, ends } = view[i];
    expiry[i] = setTimeout(() => up(i, () => room.expired(ids[i], turn, step)), ends + EXPIRE_MS - Date.now());
  };
  const results: any[] = [];
  let allowed = 0;
  const play = (step: number, turn: number) => {
    const game = room.engine as MemoryGame;
    const who = ids.indexOf(game.sequence[step]);
    if (who < 0) return;
    setTimeout(() => {
      const left = view[who].ends - Date.now();
      const shown = view[who].step;
      up(who, () => room.tap(ids[who], turn, { step: shown, left }));
      if (step + 1 < game.sequence.length && game.turnId === turn) play(step + 1, turn);
    }, pace(allowed));
  };
  ids.forEach((_, i) => phones.push((event, e) => {
    if (event === 'room:state_sync' && e.memory?.recallLeftMs != null) {
      allowed = e.memory.recallMs;
      Object.assign(view[i], { turn: e.memory.turnId, step: e.memory.step, ends: Date.now() + e.memory.recallLeftMs });
      watch(i);
    } else if (event === 'memory:step_hit') {
      Object.assign(view[i], { step: e.step, ends: Date.now() + allowed });
      watch(i);
    } else if (event === 'memory:turn_result') {
      clearTimeout(expiry[i]);
      if (i === 0) results.push(e);
    } else if (event === 'memory:recall_start' && i === 0) play(0, e.turnId);
  }));
  room.start(ids[0]);
  return { ...t, results };
}

describe.each(NETS)('memory at %s', (_, net) => {
  it('accepts quick correct patterns, even when one phone is far slower than the rest', () => {
    for (let k = 0; k < 10; k++) {
      const { room, results } = memoryTable((i) => (i === 1 ? net : { ping: 20 }), () => 450);
      while (room.state !== 'ROUND_OVER') vi.advanceTimersByTime(20);
      expect(results.map((r) => r.reason)).toEqual(Array(12).fill(null));
      vi.advanceTimersByTime(2000);
    }
  });

  it('accepts slow taps near the end of the timer, and still times out', () => {
    const slow = memoryTable(() => net, (ms) => ms - 50);
    vi.advanceTimersByTime(60_000);
    expect(slow.results.length).toBeGreaterThan(1);
    expect(slow.results.every((r) => r.outcome === 'SUCCESS')).toBe(true);
    slow.room.dispose();
    const idle = memoryTable(() => net, () => 60_000);
    while (idle.room.state !== 'TURN_MISS') vi.advanceTimersByTime(10);
    vi.advanceTimersByTime(600);
    expect(idle.results[0].reason).toBe('TIMEOUT');
    idle.room.dispose();
  });
});
