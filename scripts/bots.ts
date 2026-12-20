/**
 * Practice partners for testing with few phones: npm run bots -- K7MP 3
 * Options after the count: chance to miss (0-1, default 0.02) and server address.
 */
import { io } from 'socket.io-client';
import { ICONS } from '../shared/icons.ts';
import { EXPIRE_MS } from '../shared/rules.ts';
import type { SpawnEvent } from '../shared/types.ts';

const [code, count = '3', miss = '0.02', url = 'http://localhost:3000'] = process.argv.slice(2);
if (!code) {
  console.error('Usage: npm run bots -- ROOMCODE [count] [missChance] [url]');
  process.exit(1);
}

for (let i = 0; i < Number(count); i++) {
  const s = io(url, { transports: ['websocket'], forceNew: true });
  let me = '';
  let picking = false;
  s.on('connect', async () => {
    const res = await s.emitWithAck('room:join', { roomId: code, sessionId: `bot-${process.pid}-${i}-${'x'.repeat(16)}`, name: `Bot ${i + 1}` });
    if (!res.ok) { console.error(res.error); process.exit(1); }
    me = res.playerId;
    console.log(`Bot ${i + 1} joined ${code}`);
    await claim();
  });
  // Keep trying icons until the server grants one, exactly as a person would.
  const claim = async () => {
    if (picking) return;
    picking = true;
    for (const icon of [...ICONS].reverse()) {
      if ((await s.emitWithAck('player:select_icon', { iconId: icon.id })).ok) break;
    }
    await s.emitWithAck('player:toggle_ready', { ready: true });
    picking = false;
  };
  s.on('net:ping', (cb: () => void) => cb());
  s.on('game:spawn', (e: SpawnEvent) => {
    if (e.deviceId !== me) return;
    const at = Math.min(e.visualMs * 0.85, 300 + Math.random() * 400);
    if (Math.random() < Number(miss) || at > e.limitMs) {
      setTimeout(() => s.emit('game:expired', { sequenceId: e.sequenceId }), e.limitMs + EXPIRE_MS);
      return;
    }
    setTimeout(() => s.emit('game:tap', { sequenceId: e.sequenceId, at }), at);
  });
  // Memory Match: each bot taps its own phone when the pattern calls for it, whoever's turn it is.
  let pattern: string[] = [];
  const tapIfNext = (step: number, turnId: number, wait: number) => {
    if (pattern[step] === me || Math.random() < Number(miss) / 4) {
      setTimeout(() => s.emit('game:tap', { sequenceId: turnId }), wait);
    }
  };
  s.on('memory:turn_announce', () => { pattern = []; });
  s.on('memory:playback_step', (e: { step: number; deviceId: string }) => { pattern[e.step] = e.deviceId; });
  s.on('memory:recall_start', (e: { turnId: number }) => tapIfNext(0, e.turnId, 900));
  s.on('memory:step_hit', (e: { step: number; turnId: number }) => tapIfNext(e.step, e.turnId, 550));
  s.on('room:closed', () => process.exit(0));
}
