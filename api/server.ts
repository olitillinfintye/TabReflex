import { createServer } from 'node:http';
import { attachSockets } from '../server/sockets.ts';

/** Vercel entry point: the game server only. Vercel serves the built app itself (see vercel.json). */
const http = createServer((_req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, rooms: rooms.size, sockets: io.engine.clientsCount }));
});
const { rooms, io } = attachSockets(http, { trustProxy: true });

export default http;
