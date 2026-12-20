import { randomInt } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { CODE_ALPHABET, CODE_LENGTH, cleanName, cleanTiming, normaliseCode } from '../shared/rules.ts';
import type { Ack, ClientToServer, ServerToClient } from '../shared/types.ts';
import { Limiter } from './limiter.ts';
import { Room } from './room.ts';

const SESSION = /^[\w-]{16,64}$/;

interface Seat { room: Room; playerId: string }

export function attachSockets(http: HttpServer, opts: { trustProxy?: boolean } = {}) {
  const io = new Server<ClientToServer, ServerToClient, object, { seat?: Seat }>(http, {
    pingInterval: 5000, pingTimeout: 4000, maxHttpBufferSize: 10_000,
    destroyUpgrade: false, // Vite's dev socket shares this server
  });
  const rooms = new Map<string, Room>();
  const creates = new Limiter(10, 60_000);
  const joins = new Limiter(90, 60_000);
  const taps = new Limiter(10, 1000);

  const newCode = () => {
    let code: string;
    do code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    while (rooms.has(code));
    return code;
  };

  const close = (room: Room) => {
    room.dispose();
    rooms.delete(room.id);
  };

  io.on('connection', (socket) => {
    const forwarded = opts.trustProxy ? String(socket.handshake.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim() : '';
    const ip = forwarded || socket.handshake.address;
    const reply = (cb: unknown, res: Ack<object>) => { if (typeof cb === 'function') cb(res); };

    const leave = () => {
      const seat = socket.data.seat;
      if (!seat) return;
      socket.data.seat = undefined;
      socket.leave(seat.room.id);
      seat.room.remove(seat.playerId);
      if (seat.room.players.size === 0) close(seat.room);
    };

    const sit = (room: Room, sessionId: string, name: unknown, cb: unknown) => {
      if (socket.data.seat) {
        if (socket.data.seat.room === room) return reply(cb, { ok: true, roomId: room.id, playerId: socket.data.seat.playerId } as Ack<object>);
        leave();
      }
      socket.join(room.id); // before join() so this phone receives the first snapshot
      const res = room.join(sessionId, socket.id, cleanName(name));
      if (!res.ok) {
        socket.leave(room.id);
        return reply(cb, res);
      }
      const old = res.oldSocketId && io.sockets.sockets.get(res.oldSocketId);
      if (old) {
        old.data.seat = undefined;
        old.leave(room.id);
        old.emit('room:replaced');
      }
      socket.data.seat = { room, playerId: res.player.id };
      reply(cb, { ok: true, roomId: room.id, playerId: res.player.id } as Ack<object>);
    };

    socket.on('room:create', (p, cb) => {
      if (!SESSION.test(p?.sessionId)) return reply(cb, { ok: false, error: 'Bad session.' });
      if (!creates.allow(ip)) return reply(cb, { ok: false, error: 'Too many new tables. Wait a minute.' });
      const id = newCode();
      const room = new Room(id, (event, ...args) => { io.to(id).emit(event, ...args); });
      rooms.set(id, room);
      sit(room, p.sessionId, p.name, cb);
    });

    socket.on('room:join', (p, cb) => {
      if (!SESSION.test(p?.sessionId)) return reply(cb, { ok: false, error: 'Bad session.' });
      if (!joins.allow(ip)) return reply(cb, { ok: false, error: 'Too many tries. Wait a minute.' });
      const room = rooms.get(normaliseCode(String(p.roomId ?? '')));
      if (!room) return reply(cb, { ok: false, error: 'No table with that code.', code: 'NOT_FOUND' });
      sit(room, p.sessionId, p.name, cb);
    });

    socket.on('room:leave', leave);

    /** Every in-room action uses the seat bound to this socket, never an id sent by the client. */
    const act = (cb: unknown, run: (s: Seat) => Ack) =>
      reply(cb, socket.data.seat ? run(socket.data.seat) : { ok: false, error: 'You are not at a table.' });

    socket.on('room:config', (p, cb) => act(cb, (s) => s.room.setConfig(s.playerId, p)));
    socket.on('player:select_icon', (p, cb) => act(cb, (s) => s.room.selectIcon(s.playerId, p?.iconId)));
    socket.on('player:toggle_ready', (p, cb) => act(cb, (s) => s.room.setReady(s.playerId, p?.ready, cleanName(p?.name))));
    socket.on('game:start', (cb) => act(cb, (s) => s.room.start(s.playerId)));
    socket.on('game:reset', (cb) => act(cb, (s) => s.room.reset(s.playerId)));
    socket.on('game:tap', (p) => {
      const seat = socket.data.seat;
      if (seat && taps.allow(socket.id)) seat.room.tap(seat.playerId, p?.sequenceId, cleanTiming(p));
    });
    socket.on('game:expired', (p) => {
      const seat = socket.data.seat;
      if (seat && taps.allow(socket.id)) seat.room.expired(seat.playerId, p?.sequenceId, p?.step);
    });

    socket.on('disconnect', () => {
      taps.forget(socket.id);
      const seat = socket.data.seat;
      seat?.room.disconnect(seat.playerId, socket.id);
    });
  });

  const pinger = setInterval(() => {
    for (const socket of io.sockets.sockets.values()) {
      const seat = socket.data.seat;
      if (!seat) continue;
      const t0 = performance.now();
      socket.timeout(3500).emit('net:ping', (err: Error | null) => {
        if (!err) seat.room.setPing(seat.playerId, Math.round(performance.now() - t0));
      });
    }
    for (const room of rooms.values()) {
      if (room.state !== 'LOBBY') continue;
      const pings = [...room.players.values()].flatMap((p) => (p.pingMs === null ? [] : [[p.id, p.pingMs] as const]));
      io.to(room.id).volatile.emit('net:pings', Object.fromEntries(pings));
    }
  }, 2000);

  const sweeper = setInterval(() => {
    const now = Date.now();
    creates.sweep();
    joins.sweep();
    for (const room of rooms.values()) {
      const abandoned = room.emptySince !== null && now - room.emptySince > 2 * 60_000;
      const idle = now - room.lastActivityAt > 30 * 60_000;
      if (!abandoned && !idle) continue;
      for (const p of room.connected()) {
        const s = io.sockets.sockets.get(p.socketId!);
        if (s) s.data.seat = undefined;
      }
      io.to(room.id).emit('room:closed');
      io.in(room.id).socketsLeave(room.id);
      close(room);
    }
  }, 60_000);

  const shutdown = async () => {
    io.emit('room:notice', { text: 'The server is restarting. Back in a moment!' });
    clearInterval(pinger);
    clearInterval(sweeper);
    for (const room of [...rooms.values()]) close(room);
    await io.close();
  };

  return { io, rooms, shutdown };
}
