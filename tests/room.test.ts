import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceWeight, playerWeight } from '../server/rng.ts';
import { Room, TIMING } from '../server/room.ts';
import { ICONS } from '../shared/icons.ts';
import { MAX_TRAVEL_MS, TAP_SLACK_MS, cleanName, fuseMs, normaliseCode } from '../shared/rules.ts';
import type { Config, Mode } from '../shared/types.ts';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function table(n: number, config: Partial<Config> = {}) {
  const events: [string, any][] = [];
  const room = new Room('K7MP', (e, ...a) => { events.push([e, a[0]]); });
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const res = room.join(`session-${i}`, `sock-${i}`, `P${i}`);
    if (!res.ok) throw new Error(res.error);
    ids.push(res.player.id);
    room.selectIcon(ids[i], ICONS[i].id);
    room.setReady(ids[i], true);
  }
  if (n) room.setConfig(ids[0], config);
  const of = (name: string) => events.filter(([e]) => e === name).map(([, p]) => p);
  return { room, ids, of };
}

function untilSpawn(room: Room) {
  for (let i = 0; i < 1000 && room.state !== 'ACTIVE_SPAWN'; i++) vi.advanceTimersByTime(10);
  expect(room.state).toBe('ACTIVE_SPAWN');
}
const hit = (room: Room) => room.tap(room.targets[0].deviceId, room.targets[0].seq);
const p = (room: Room, id: string) => room.players.get(id)!;

describe('unique icons', () => {
  it('gives a contested icon to the first player only', () => {
    const { room } = table(0);
    const a = room.join('session-a', 's1', 'Ann');
    const b = room.join('session-b', 's2', 'Bob');
    if (!a.ok || !b.ok) throw new Error();
    expect(room.selectIcon(a.player.id, 'bolt').ok).toBe(true);
    expect(room.selectIcon(b.player.id, 'bolt')).toMatchObject({ ok: false, code: 'TAKEN' });
    expect(b.player.iconId).toBeNull();
    room.selectIcon(a.player.id, 'star'); // switching frees the old one
    expect(room.selectIcon(b.player.id, 'bolt').ok).toBe(true);
  });

  it('holds the icon for 45s after a disconnect, then frees it', () => {
    const { room, ids } = table(3);
    room.setReady(ids[2], false);
    room.disconnect(ids[0], 'sock-0');
    vi.advanceTimersByTime(TIMING.seatHold - 100);
    expect(room.selectIcon(ids[2], 'bolt').ok).toBe(false);
    vi.advanceTimersByTime(200);
    expect(room.selectIcon(ids[2], 'bolt').ok).toBe(true);
  });

  it('frees the icon at once when a player leaves', () => {
    const { room, ids } = table(2);
    room.remove(ids[0]);
    room.setReady(ids[1], false);
    expect(room.selectIcon(ids[1], 'bolt').ok).toBe(true);
  });

  it('seats ten unique icons and rejects an eleventh phone', () => {
    const { room } = table(10);
    expect(new Set([...room.players.values()].map((x) => x.iconId)).size).toBe(10);
    expect(room.join('session-x', 'sx', 'X')).toMatchObject({ ok: false, code: 'FULL' });
  });

  it('locks icons while ready or mid-round, and rejects junk', () => {
    const { room, ids } = table(2);
    expect(room.selectIcon(ids[0], 'sun').ok).toBe(false);
    expect(room.selectIcon(ids[0], '__proto__').ok).toBe(false);
    room.start(ids[0]);
    expect(room.setReady(ids[0], false).ok).toBe(false);
  });
});

describe('bomb mode', () => {
  it('only the host can start, and only with 2 ready', () => {
    const { room, ids } = table(2);
    expect(room.start(ids[1]).ok).toBe(false);
    room.setReady(ids[1], false);
    expect(room.start(ids[0]).ok).toBe(false);
    room.setReady(ids[1], true);
    expect(room.start(ids[0]).ok).toBe(true);
    expect(room.start(ids[0]).ok).toBe(false);
  });

  it('counts 3-2-1, speeds up, and explodes on a miss', () => {
    const { room, ids, of } = table(4);
    room.start(ids[0]);
    untilSpawn(room);
    expect(of('game:countdown').map((e) => e.secondsRemaining)).toEqual([3, 2, 1]);
    for (let i = 0; i < 12; i++) { hit(room); untilSpawn(room); }
    const spawns = of('game:spawn');
    expect(spawns[0].visualMs).toBe(2200);
    for (let i = 1; i < spawns.length; i++) expect(spawns[i].visualMs).toBeLessThan(spawns[i - 1].visualMs);
    const loser = room.targets[0].playerId;
    vi.advanceTimersByTime(room.targets[0].visualMs + MAX_TRAVEL_MS + 1);
    expect(room.state).toBe('ROUND_OVER');
    expect(of('game:over')).toHaveLength(1);
    expect(room.result).toMatchObject({ loserId: loser, turns: 12, reason: 'TIMEOUT' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('judges a tap by when the finger landed, not when it arrived', () => {
    const late = (at: unknown, arrives: number) => {
      const { room, ids } = table(2);
      room.start(ids[0]);
      untilSpawn(room);
      const t = room.targets[0];
      vi.advanceTimersByTime(t.limitMs + arrives);
      room.tap(t.deviceId, t.seq, { at: at as number });
      const { turn } = room;
      room.dispose();
      return turn;
    };
    expect(late(2190, 600)).toBe(1);
    expect(late(2200 + TAP_SLACK_MS, 600)).toBe(1);
    expect(late(2200 + TAP_SLACK_MS + 1, 600)).toBe(0);
    expect(late(2190, MAX_TRAVEL_MS + 1)).toBe(0);
  });

  it('explodes as soon as the lit phone reports an empty ring, and ignores early or false reports', () => {
    const { room, ids } = table(3);
    room.start(ids[0]);
    untilSpawn(room);
    const t = room.targets[0];
    room.expired(t.deviceId, t.seq);
    vi.advanceTimersByTime(t.limitMs + 10);
    room.expired(ids.find((i) => i !== t.deviceId)!, t.seq);
    room.expired(t.deviceId, t.seq - 1);
    expect(room.state).toBe('ACTIVE_SPAWN');
    room.expired(t.deviceId, t.seq);
    expect(room.result).toMatchObject({ reason: 'TIMEOUT', loserId: t.playerId });
  });

  it('removes network delay from reaction times, but caps impossible claims', () => {
    const { room, ids, of } = table(2);
    ids.forEach((id) => room.setPing(id, 200));
    room.start(ids[0]);
    for (const at of [400, 0]) {
      untilSpawn(room);
      vi.advanceTimersByTime(600);
      room.tap(room.targets[0].deviceId, room.targets[0].seq, { at });
    }
    const [honest, claimed] = of('game:defused').map((e) => e.reactionMs);
    expect(honest).toBe(400);
    expect(claimed).toBeGreaterThanOrEqual(350); // 600 ms after the spawn, minus 200 ms ping and a 50 ms margin
    expect(claimed).toBeLessThan(361);
  });

  it('ignores stale, repeated and wrong-phone taps', () => {
    const { room, ids } = table(3);
    room.start(ids[0]);
    untilSpawn(room);
    const t = room.targets[0];
    room.tap(ids.find((i) => i !== t.deviceId)!, t.seq);
    room.tap(t.deviceId, t.seq - 1);
    expect(room.turn).toBe(0);
    room.tap(t.deviceId, t.seq);
    room.tap(t.deviceId, t.seq);
    expect(room.turn).toBe(1);
  });

  it('strict: tapping a dark phone detonates, but a stale tap does not', () => {
    const { room, ids } = table(3, { misTapPolicy: 'strict' });
    room.start(ids[0]);
    untilSpawn(room);
    const t = room.targets[0];
    const other = ids.find((i) => i !== t.deviceId)!;
    room.tap(other, t.seq - 1);
    expect(room.state).toBe('ACTIVE_SPAWN');
    room.tap(other, t.seq);
    expect(room.result).toMatchObject({ reason: 'MISTAP', loserId: t.playerId });
  });

  it('rematch resets the round', () => {
    const { room, ids } = table(2);
    room.start(ids[0]);
    untilSpawn(room);
    hit(room);
    untilSpawn(room);
    vi.advanceTimersByTime(5000);
    expect(room.start(ids[0]).ok).toBe(true);
    expect(room.turn).toBe(0);
    expect(p(room, ids[0]).hits + p(room, ids[1]).hits).toBe(0);
  });
});

describe('solo practice and nicknames', () => {
  it('lets one player start when the table allows it', () => {
    const room = new Room('', () => {}, Math.random, 1);
    const res = room.join('solo', 'solo', '');
    if (!res.ok) throw new Error();
    room.selectIcon(res.player.id, 'star');
    room.setReady(res.player.id, true);
    expect(room.start(res.player.id).ok).toBe(true);
    for (let i = 0; i < 5; i++) { untilSpawn(room); hit(room); }
    expect(room.turn).toBe(5);
    vi.advanceTimersByTime(5000);
    expect(room.result).toMatchObject({ loserId: res.player.id, turns: 5 });
  });

  it('takes a nickname with Ready and keeps the old one when it is blank', () => {
    const { room, ids } = table(2);
    room.setReady(ids[0], true, 'Leo');
    room.setReady(ids[0], false, '');
    expect(p(room, ids[0]).name).toBe('Leo');
  });
});

describe('other modes', () => {
  it('lives: losing hearts, elimination, last one standing', () => {
    const { room, ids, of } = table(3, { modes: ['lives'] });
    room.start(ids[0]);
    for (let i = 0; i < 20 && room.state !== 'ROUND_OVER'; i++) {
      untilSpawn(room);
      expect(p(room, room.targets[0].playerId).lives).toBeGreaterThan(0);
      vi.advanceTimersByTime(room.targets[0].visualMs + MAX_TRAVEL_MS + 1);
    }
    expect(room.state).toBe('ROUND_OVER');
    expect([...room.players.values()].filter((x) => x.lives > 0).map((x) => x.id)).toEqual([room.result!.winnerId]);
    expect(of('game:penalty').length).toBeGreaterThanOrEqual(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('score: runs 60s, 100-300 points per hit (double when golden), never below zero', () => {
    const { room, ids, of } = table(3, { modes: ['score'] });
    room.start(ids[0]);
    vi.advanceTimersByTime(3000);
    const t0 = Date.now();
    let seen = 0;
    while ((room.state as string) !== 'ROUND_OVER') {
      const t = room.targets[0];
      if (t && t.seq > seen) {
        seen = t.seq;
        if (seen % 5) { vi.advanceTimersByTime(300); if (room.targets[0] === t) hit(room); }
      }
      vi.advanceTimersByTime(10);
    }
    expect(Date.now() - t0).toBeGreaterThanOrEqual(60_000);
    expect(Date.now() - t0).toBeLessThan(60_000 + MAX_TRAVEL_MS + 300);
    expect(of('game:penalty').length).toBeGreaterThan(0);
    for (const e of of('game:defused')) {
      expect(e.points).toBeGreaterThanOrEqual(100);
      expect(e.points).toBeLessThanOrEqual(600);
    }
    const board = room.result!.leaderboard;
    expect(board.every((r) => r.score >= 0)).toBe(true);
    expect(room.result!.winnerId).toBe(board[0].id);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('chaos: after turn 10, two icons on two phones for two players', () => {
    const { room, ids } = table(4, { modes: ['chaos'], misTapPolicy: 'strict' });
    room.start(ids[0]);
    for (let i = 0; i < 10; i++) {
      untilSpawn(room);
      expect(room.targets).toHaveLength(1);
      hit(room);
    }
    untilSpawn(room);
    const [a, b] = room.targets;
    expect(a.deviceId).not.toBe(b.deviceId);
    expect(a.playerId).not.toBe(b.playerId);
    room.tap(b.deviceId, b.seq);
    room.tap(b.deviceId, a.seq); // a second finger on the phone just defused
    expect(room.state).toBe('ACTIVE_SPAWN');
    expect(room.targets).toEqual([a]);
    room.tap(a.deviceId, a.seq);
    expect(room.turn).toBe(12);
    expect(room.state).toBe('HIT_FEEDBACK');
  });
});

describe('mixed modes', () => {
  const missOne = (room: Room) => {
    untilSpawn(room);
    const t = room.targets[0];
    vi.advanceTimersByTime(t.limitMs + MAX_TRAVEL_MS + 1);
    return t.playerId;
  };

  it('accepts one to three known modes', () => {
    const { room, ids } = table(2);
    const set = (modes: unknown) => room.setConfig(ids[0], { modes: modes as Mode[] }).ok;
    expect(set([])).toBe(false);
    expect(set(['junk'])).toBe(false);
    expect(set(['bomb', 'lives', 'score', 'chaos'])).toBe(false);
    expect(room.config.modes).toEqual(['bomb']);
    expect(set(['chaos', 'score', 'score', 'lives'])).toBe(true);
    expect(room.config.modes).toEqual(['lives', 'score', 'chaos']);
  });

  it('bomb + lives: the first player to lose three hearts ends it', () => {
    const { room, ids } = table(5, { modes: ['bomb', 'lives'] });
    room.start(ids[0]);
    while ((room.state as string) !== 'ROUND_OVER') missOne(room);
    expect([...room.players.values()].filter((x) => x.lives === 0).map((x) => x.id)).toEqual([room.result!.loserId]);
    expect(room.result!.winnerId).toBeNull();
    expect(room.result!.leaderboard.at(-1)!.id).toBe(room.result!.loserId);
  });

  it('bomb + score: one miss ends it, and whoever blew up cannot win', () => {
    const { room, ids } = table(2, { modes: ['bomb', 'score'] });
    room.start(ids[0]);
    for (let i = 0; i < 8; i++) { untilSpawn(room); hit(room); }
    const loser = missOne(room);
    expect(room.result).toMatchObject({ reason: 'TIMEOUT', loserId: loser, winnerId: ids.find((i) => i !== loser) });
  });

  it('lives + score: a miss costs a heart and points', () => {
    const { room, ids, of } = table(3, { modes: ['lives', 'score'] });
    room.start(ids[0]);
    untilSpawn(room);
    const who = room.targets[0].playerId;
    p(room, who).score = 250;
    missOne(room);
    expect(of('game:penalty')[0]).toMatchObject({ playerId: who, livesLeft: 2, points: -100 });
    while ((room.state as string) !== 'ROUND_OVER') missOne(room);
    expect(p(room, room.result!.winnerId!).lives).toBeGreaterThan(0);
  });

  it('every mix finishes cleanly, with double icons only in chaos', () => {
    const all: Mode[] = ['bomb', 'lives', 'score', 'chaos'];
    for (let bits = 1; bits < 15; bits++) {
      const modes = all.filter((_, i) => bits & (1 << i));
      const { room, ids } = table(4, { modes });
      room.start(ids[0]);
      let doubles = 0;
      for (let i = 0; i < 400 && (room.state as string) !== 'ROUND_OVER'; i++) {
        if (room.targets.length > 1) doubles++;
        if (room.targets.length && i < 250) { vi.advanceTimersByTime(250); if (room.targets.length) hit(room); }
        else vi.advanceTimersByTime(i < 250 ? 100 : 3000);
      }
      expect(room.state, modes.join('+')).toBe('ROUND_OVER');
      expect(doubles > 0, modes.join('+')).toBe(modes.includes('chaos'));
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('score: a tap made just before the end still counts, and nobody pays for an unfinished fuse', () => {
    for (const tapped of [true, false]) {
      const { room, ids, of } = table(2, { modes: ['score'] });
      room.start(ids[0]);
      let t = room.targets[0];
      while (!t || t.limitMs === t.visualMs) {
        if (t) hit(room);
        vi.advanceTimersByTime(10);
        t = room.targets[0];
      }
      const { turn } = room;
      vi.advanceTimersByTime(t.limitMs + 200);
      expect(room.state).toBe('ACTIVE_SPAWN');
      if (tapped) room.tap(t.deviceId, t.seq, { at: t.limitMs - 5 });
      else room.expired(t.deviceId, t.seq);
      vi.advanceTimersByTime(TIMING.hitFeedback);
      expect(room.result).toMatchObject({ reason: 'TIME_UP', turns: turn + (tapped ? 1 : 0) });
      expect(of('game:penalty')).toHaveLength(0);
    }
  });
});

describe('dropped phones', () => {
  it('moves the icon when the lit phone drops, without a penalty', () => {
    const { room, ids, of } = table(4);
    room.start(ids[0]);
    untilSpawn(room);
    const { deviceId, seq } = room.targets[0];
    room.disconnect(deviceId, p(room, deviceId).socketId!);
    expect(of('game:cancelled')).toEqual([{ sequenceId: seq }]);
    untilSpawn(room);
    expect(room.targets[0].deviceId).not.toBe(deviceId);
  });

  it('returns to the lobby below 2 phones', () => {
    const { room, ids } = table(2);
    room.start(ids[0]);
    untilSpawn(room);
    room.disconnect(ids[1], 'sock-1');
    expect(room.state).toBe('LOBBY');
    vi.advanceTimersByTime(5000);
    expect(room.state).toBe('LOBBY');
  });

  it('keeps the seat on reconnect and ignores the old socket closing late', () => {
    const { room, ids } = table(3);
    expect(room.join('session-1', 'sock-new', '')).toMatchObject({ ok: true, oldSocketId: 'sock-1' });
    room.disconnect(ids[1], 'sock-1');
    expect(p(room, ids[1])).toMatchObject({ socketId: 'sock-new', iconId: ICONS[1].id, ready: true });
  });

  it('promotes a new host after 10s, or at once if the host leaves', () => {
    const { room, ids } = table(3);
    room.disconnect(ids[0], 'sock-0');
    vi.advanceTimersByTime(9000);
    expect(room.hostId).toBe(ids[0]);
    vi.advanceTimersByTime(1500);
    expect(room.hostId).toBe(ids[1]);
    room.remove(ids[1]);
    expect(room.hostId).toBe(ids[2]);
  });

  it('keeps the host if they return in time', () => {
    const { room, ids } = table(3);
    room.disconnect(ids[0], 'sock-0');
    vi.advanceTimersByTime(5000);
    room.join('session-0', 'again', '');
    vi.advanceTimersByTime(60_000);
    expect(room.hostId).toBe(ids[0]);
  });

  it('late joiners watch until the next round', () => {
    const { room, ids } = table(2);
    room.start(ids[0]);
    const late = room.join('session-late', 'sl', 'Late');
    if (!late.ok) throw new Error();
    expect(room.selectIcon(late.player.id, 'sun').ok).toBe(true);
    room.setReady(late.player.id, true);
    for (let i = 0; i < 15; i++) {
      untilSpawn(room);
      expect([room.targets[0].deviceId, room.targets[0].playerId]).not.toContain(late.player.id);
      hit(room);
    }
  });
});

describe('rules', () => {
  it('matches the documented curve', () => {
    expect(fuseMs('bomb', 1)).toBe(2200);
    expect(fuseMs('bomb', 17)).toBeGreaterThan(1000);
    expect(fuseMs('bomb', 18)).toBeLessThan(1000);
    expect(fuseMs('bomb', 500)).toBe(750);
  });
  it('weights phones and players as documented', () => {
    expect(deviceWeight('a', ['b', 'a'], 3)).toBe(0.15);
    expect(deviceWeight('b', ['b', 'a'], 3)).toBe(0.6);
    expect(deviceWeight('a', ['b', 'a'], 2)).toBe(1);
    expect(deviceWeight('z', ['a', 'b', 'a', 'b'], 5)).toBe(1.25);
    expect(playerWeight(4, false)).toBe(2);
    expect(playerWeight(0, true)).toBe(0.35);
  });
  it('cleans names and codes', () => {
    expect(cleanName('  <b>Ann!!</b>  ')).toBe('bAnnb');
    expect(cleanName('አበበ በቀለ')).toBe('አበበ በቀለ');
    expect(cleanName('abcdefghijklmnop')).toHaveLength(12);
    expect(normaliseCode(' k7-mp ')).toBe('K7MP');
  });
});
