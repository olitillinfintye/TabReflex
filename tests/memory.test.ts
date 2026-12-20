import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_TIMING as T, MemoryGame, makeSequence } from '../server/memory.ts';
import { Room, TIMING } from '../server/room.ts';
import { ICONS } from '../shared/icons.ts';
import { MAX_TRAVEL_MS, memoryPace } from '../shared/rules.ts';
import type { Config, RoomState } from '../shared/types.ts';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function match(n: number, config: Partial<Config> = {}) {
  const events: [string, any][] = [];
  const room = new Room('K7MP', (e, ...a) => { events.push([e, structuredClone(a[0])]); });
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const res = room.join(`session-${i}`, `sock-${i}`, `P${i}`);
    if (!res.ok) throw new Error(res.error);
    ids.push(res.player.id);
    room.selectIcon(ids[i], ICONS[i].id);
    room.setReady(ids[i], true);
    room.setPing(ids[i], 20);
  }
  expect(room.setConfig(ids[0], { game: 'memory', ...config }).ok).toBe(true);
  expect(room.start(ids[0]).ok).toBe(true);
  const game = () => room.engine as MemoryGame;
  const until = (state: RoomState) => {
    for (let i = 0; i < 6000 && room.state !== state; i++) vi.advanceTimersByTime(10);
    expect(room.state).toBe(state);
  };
  const recall = () => { until('PLAYER_RECALL'); vi.advanceTimersByTime(T.arm + 10); };
  const tap = (id = game().sequence[game().step]) => room.tap(id, game().turnId);
  const solve = () => {
    recall();
    for (const id of [...game().sequence]) { tap(id); vi.advanceTimersByTime(250); }
    until('TURN_SUCCESS');
  };
  const blunder = () => {
    recall();
    tap(ids.find((id) => id !== game().sequence[game().step]));
    vi.advanceTimersByTime(T.reorder);
    expect(room.state).toBe('TURN_MISS');
  };
  const of = (name: string) => events.filter(([e]) => e === name).map(([, p]) => p);
  return { room, ids, game, until, recall, tap, solve, blunder, of };
}

describe('pattern', () => {
  it('never flashes one phone three times running with 3+ phones, but does repeat', () => {
    let doubles = 0;
    for (let i = 0; i < 400; i++) {
      const s = makeSequence(['a', 'b', 'c', 'd'], 10, Math.random);
      for (let k = 1; k < s.length; k++) {
        if (s[k] === s[k - 1]) doubles++;
        expect(k > 1 && s[k] === s[k - 1] && s[k] === s[k - 2]).toBe(false);
      }
    }
    expect(doubles / 3600).toBeGreaterThan(0.06);
    expect(doubles / 3600).toBeLessThan(0.2);
  });

  it('plays every step with a dark gap, then unlocks', () => {
    const { of, recall, game } = match(3);
    recall();
    expect(of('memory:playback_step').map((e) => e.deviceId)).toEqual(game().sequence);
    expect(game().sequence).toHaveLength(3);
    for (let r = 1; r < 9; r++) expect(memoryPace(r).gapMs).toBeGreaterThanOrEqual(170);
  });

  it('never sends the pattern ahead of time', () => {
    const { room, until } = match(3);
    until('TURN_ANNOUNCE');
    expect(JSON.stringify(room.snapshot())).not.toContain('sequence":');
  });

  it('gives each phone its own note', () => {
    const { room } = match(10);
    expect(new Set(Object.values(room.snapshot().memory!.notes)).size).toBe(10);
  });
});

describe('recall', () => {
  it('ignores taps before the table unlocks', () => {
    const { room, until, tap, ids, game } = match(3);
    until('TURN_ANNOUNCE');
    ids.forEach((id) => tap(id));
    until('PATTERN_PLAYBACK');
    ids.forEach((id) => tap(id));
    until('PLAYER_RECALL');
    ids.forEach((id) => tap(id)); // still inside the 400ms arming delay
    expect(room.state).toBe('PLAYER_RECALL');
    expect(game().step).toBe(0);
  });

  it('accepts the same phone twice in a row', () => {
    const { room, until, recall, game, ids } = match(3);
    until('TURN_ANNOUNCE');
    game().sequence = [ids[1], ids[1], ids[2]];
    recall();
    for (const id of game().sequence) { room.tap(id, game().turnId); vi.advanceTimersByTime(220); }
    until('TURN_SUCCESS');
  });

  it('forgives two quick taps that arrive in the wrong order', () => {
    const { room, until, recall, game, ids } = match(3);
    until('TURN_ANNOUNCE');
    game().sequence = [ids[0], ids[1], ids[2]];
    recall();
    room.tap(ids[1], game().turnId);
    vi.advanceTimersByTime(60);
    room.tap(ids[0], game().turnId);
    expect(game().step).toBe(2);
    vi.advanceTimersByTime(300);
    expect(room.state).toBe('PLAYER_RECALL');
  });

  it('drops taps from an earlier turn', () => {
    const { room, recall, game, ids } = match(3);
    recall();
    ids.forEach((id) => room.tap(id, game().turnId - 1));
    vi.advanceTimersByTime(300);
    expect(room.state).toBe('PLAYER_RECALL');
    expect(game().step).toBe(0);
  });

  it('times out per tap, and waits forever when relaxed', () => {
    const timed = match(3);
    timed.recall();
    vi.advanceTimersByTime(4000);
    timed.tap();
    vi.advanceTimersByTime(4000); // the clock restarted
    expect(timed.room.state).toBe('PLAYER_RECALL');
    vi.advanceTimersByTime(500 + MAX_TRAVEL_MS);
    expect(timed.room.state).toBe('TURN_MISS');
    expect(timed.of('memory:turn_result')[0]).toMatchObject({ reason: 'TIMEOUT', out: true });

    const relaxed = match(3, { memoryTimed: false });
    relaxed.recall();
    vi.advanceTimersByTime(600_000);
    expect(relaxed.room.state).toBe('PLAYER_RECALL');
  });
});

describe('matches', () => {
  it('elimination: grows each round, skips the fallen, keeps their phones in play', () => {
    const { room, ids, game, solve, blunder, until, of } = match(4);
    blunder();
    const out = game().activeId;
    expect(of('memory:turn_result')[0].expectedId).toBeTruthy();
    for (let i = 0; i < 3; i++) { until('TURN_ANNOUNCE'); expect(game().sequence).toHaveLength(3); solve(); }
    const flashed = new Set<string>();
    for (let i = 0; i < 12; i++) {
      until('TURN_ANNOUNCE');
      expect(game().activeId).not.toBe(out);
      expect(game().sequence).toHaveLength(4 + Math.floor(i / 3));
      game().sequence.forEach((id) => flashed.add(id));
      solve();
    }
    expect(flashed).toContain(out);
    blunder();
    until('TURN_ANNOUNCE');
    blunder();
    until('ROUND_OVER');
    expect(room.result).toMatchObject({ modes: [], reason: 'LAST_STANDING' });
    expect(room.result!.leaderboard.at(-1)!.id).toBe(out);
    expect(room.players.get(room.result!.winnerId!)!.lives).toBeGreaterThan(0);
    expect(room.result!.leaderboard).toHaveLength(ids.length);
  });

  it('marathon: everyone plays every round and points decide', () => {
    const { room, game, solve, blunder, until } = match(2, { memoryMode: 'marathon', memoryRounds: 3 });
    until('TURN_ANNOUNCE');
    const ace = game().activeId;
    for (let i = 0; i < 6; i++) {
      until('TURN_ANNOUNCE');
      if (game().activeId === ace) solve(); else blunder();
    }
    until('ROUND_OVER');
    expect(room.result).toMatchObject({ winnerId: ace, reason: 'ROUNDS_DONE', memory: { rounds: 3, longest: 5 } });
    expect(room.result!.leaderboard[0].score).toBe((3 + 4 + 5) * 125);
    expect(room.result!.leaderboard[0].accuracy).toBe(100);
  });

  it('switches to Reflex and back with no timers left over', () => {
    const { room, ids, blunder, until, of } = match(2);
    blunder();
    until('ROUND_OVER');
    room.setConfig(ids[0], { game: 'reflex' });
    expect(room.start(ids[0]).ok).toBe(true);
    const turns = of('memory:turn_announce').length;
    until('ACTIVE_SPAWN');
    until('ROUND_OVER');
    expect(room.result!.modes).toEqual(['bomb']);
    expect(of('memory:turn_announce')).toHaveLength(turns);
    room.setConfig(ids[0], { game: 'memory' });
    room.start(ids[0]);
    until('TURN_ANNOUNCE');
    expect(room.players.get(ids[0])!.iconId).toBe(ICONS[0].id);
  });

  it('checks settings', () => {
    const { room, ids, blunder, until } = match(2);
    expect(room.setConfig(ids[0], { game: 'reflex' }).ok).toBe(false);
    blunder();
    until('ROUND_OVER');
    room.setConfig(ids[0], { memoryRounds: 99, memoryStart: 9 as 3, memoryTimed: 'x' as never });
    expect(room.config).toMatchObject({ memoryRounds: 5, memoryStart: 3, memoryTimed: true });
  });
});

describe('phones dropping out', () => {
  const sock = (room: Room, id: string) => room.players.get(id)!.socketId!;

  it('replays the turn when a phone in the pattern drops', () => {
    const { room, until, game, recall } = match(4);
    until('PATTERN_PLAYBACK');
    const { activeId, turnId } = game();
    const victim = game().sequence.find((id) => id !== activeId) ?? (() => {
      const id = [...room.players.keys()].find((x) => x !== activeId)!;
      game().sequence[1] = id;
      return id;
    })();
    room.disconnect(victim, sock(room, victim));
    expect(room.state).toBe('TURN_ANNOUNCE');
    expect(game().activeId).toBe(activeId);
    expect(game().turnId).toBe(turnId + 1);
    expect(game().sequence).not.toContain(victim);
    recall();
  });

  it('waits for the active player, then replays or drops them', () => {
    const { room, recall, game, until, of } = match(3);
    recall();
    const { activeId } = game();
    const { sessionId } = room.players.get(activeId)!;
    room.disconnect(activeId, sock(room, activeId));
    expect(room.state).toBe('TURN_PAUSED');
    vi.advanceTimersByTime(3000);
    room.join(sessionId, 'sock-new', '');
    expect(room.state).toBe('TURN_ANNOUNCE');
    expect(game().activeId).toBe(activeId);
    recall();
    room.disconnect(activeId, 'sock-new');
    vi.advanceTimersByTime(T.reconnect);
    expect(of('memory:turn_result').at(-1)).toMatchObject({ reason: 'DISCONNECTED', out: true });
    until('TURN_ANNOUNCE');
    expect(game().activeId).not.toBe(activeId);
  });

  it('marathon skips an offline player without knocking them out', () => {
    const { room, recall, game } = match(3, { memoryMode: 'marathon' });
    recall();
    const { activeId } = game();
    room.disconnect(activeId, sock(room, activeId));
    vi.advanceTimersByTime(T.reconnect);
    expect(room.state).toBe('TURN_ANNOUNCE');
    expect(game().activeId).not.toBe(activeId);
    expect(room.players.get(activeId)!.lives).toBeGreaterThan(0);
  });

  it('returns to the lobby when only one phone is left', () => {
    const { room, recall, ids, of } = match(2, { memoryMode: 'marathon' });
    recall();
    room.disconnect(ids[1], 'sock-1');
    vi.advanceTimersByTime(T.reconnect + T.miss + T.reconnect + 10_000);
    expect(room.state).toBe('LOBBY');
    expect(room.snapshot().memory).toBeNull();
    expect(of('room:notice').at(-1).text).toContain('at least 2');
    vi.advanceTimersByTime(TIMING.seatHold);
    expect(room.state).toBe('LOBBY');
  });

  it('ends the match when everyone else leaves', () => {
    const { room, recall, ids } = match(3);
    recall();
    room.remove(ids[0]);
    room.remove(ids[1]);
    expect(room.state).toBe('ROUND_OVER');
    expect(room.result!.winnerId).toBe(ids[2]);
  });

  it('never gets stuck, whatever drops and whenever', () => {
    for (let run = 0; run < 150; run++) {
      const { room, ids, game } = match(5, { memoryMode: run % 2 ? 'marathon' : 'elimination', memoryRounds: 3 });
      let n = 0;
      for (let i = 0; i < 12_000 && room.state !== 'ROUND_OVER' && room.state !== 'LOBBY'; i++) {
        vi.advanceTimersByTime(50);
        if (Math.random() < 0.004) {
          const q = room.players.get(ids[Math.floor(Math.random() * 5)]);
          if (q?.socketId) room.disconnect(q.id, q.socketId);
          else if (q) room.join(q.sessionId, `again-${n++}`, '');
        }
        const g = game();
        if (g && room.state === 'PLAYER_RECALL' && Math.random() < 0.15) {
          room.tap(Math.random() < 0.97 ? g.sequence[g.step] : ids[0], g.turnId);
        }
      }
      expect(['ROUND_OVER', 'LOBBY']).toContain(room.state);
      room.dispose();
    }
  });
});
