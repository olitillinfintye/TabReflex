import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { attachSockets } from '../server/sockets.ts';

const http = createServer();
const server = attachSockets(http);
const open: Socket[] = [];
let url = '';

beforeAll(async () => {
  await new Promise<void>((r) => { http.listen(0, '127.0.0.1', r); });
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(async () => {
  open.forEach((s) => s.close());
  await server.shutdown();
});

const phone = () => {
  const s = connect(url, { transports: ['websocket'], forceNew: true });
  open.push(s);
  return s;
};
const ask = (s: Socket, ev: string, ...a: unknown[]) => s.timeout(2000).emitWithAck(ev, ...a);

it('resolves an icon race between real sockets, and hides session ids', async () => {
  const host = phone();
  const snaps: unknown[] = [];
  host.on('room:state_sync', (s) => snaps.push(s));
  const made = await ask(host, 'room:create', { sessionId: 'secret-session-host-1', name: 'Host' });
  const rest = Array.from({ length: 5 }, phone);
  await Promise.all(rest.map((s, i) => ask(s, 'room:join', { roomId: made.roomId, sessionId: `secret-session-guest-${i}`, name: `G${i}` })));
  const picks = await Promise.all([host, ...rest].map((s) => ask(s, 'player:select_icon', { iconId: 'crown' })));
  expect(picks.filter((r) => r.ok)).toHaveLength(1);
  expect(picks.filter((r) => r.code === 'TAKEN')).toHaveLength(5);
  expect(snaps.length).toBeGreaterThan(5);
  expect(JSON.stringify(snaps)).not.toContain('secret-session');
});

it('survives unknown rooms, outsiders and malformed packets', async () => {
  const s = phone();
  expect(await ask(s, 'room:join', { roomId: 'ZZZZ', sessionId: 'secret-session-lost-1', name: '' })).toMatchObject({ code: 'NOT_FOUND' });
  expect(await ask(s, 'game:start')).toMatchObject({ ok: false });
  for (const ev of ['room:create', 'room:join', 'room:config', 'player:select_icon', 'player:toggle_ready', 'game:start', 'game:reset', 'game:tap']) {
    s.emit(ev);
    s.emit(ev, null);
    s.emit(ev, 5, 'x');
  }
  expect(await ask(s, 'room:create', { sessionId: 'secret-session-lost-1', name: {} })).toMatchObject({ ok: true });
  expect(await ask(s, 'room:config', null)).toMatchObject({ ok: true });
});
