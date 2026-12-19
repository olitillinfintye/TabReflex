import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { attachSockets } from './sockets.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dev = process.argv.includes('--dev');
const fixedPort = Number(process.env.PORT) || null;
let port = fixedPort ?? 3000;

/** Addresses other phones on the same Wi-Fi can reach, best guess first. */
function lanAddresses(): string[] {
  const score = (name: string, ip: string) =>
    (/virtual|vethernet|vmware|vbox|wsl|docker|hyper-v|tailscale|vpn/i.test(name) || ip.startsWith('192.168.56.') ? 10 : 0)
    + (/wi-?fi|wlan|^en0/i.test(name) ? 0 : 1)
    + (ip.startsWith('169.254.') ? 20 : 0);
  return Object.entries(networkInterfaces())
    .flatMap(([name, list]) => (list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ name, ip: i.address })))
    .sort((a, b) => score(a.name, a.ip) - score(b.name, b.ip))
    .map((i) => i.ip);
}

const app = express();
app.disable('x-powered-by');
const http = createServer(app);
const { rooms, io, shutdown } = attachSockets(http, { trustProxy: process.env.TRUST_PROXY === '1' });

app.get('/healthz', (_req, res) => { res.json({ ok: true, rooms: rooms.size, sockets: io.engine.clientsCount }); });
app.get('/api/info', (_req, res) => {
  const ip = lanAddresses()[0];
  res.json({ joinOrigin: process.env.PUBLIC_URL?.replace(/\/$/, '') ?? (ip ? `http://${ip}:${port}` : null) });
});

if (dev) {
  const { createServer: createVite } = await import('vite');
  const vite = await createVite({ root, server: { middlewareMode: true, hmr: { server: http } }, appType: 'spa' });
  app.use(vite.middlewares);
} else {
  const dist = path.join(root, 'dist');
  if (!existsSync(dist)) {
    console.error('No build found. Run "npm run build" first.');
    process.exit(1);
  }
  app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
  app.use(express.static(dist));
  app.get('/{*any}', (_req, res) => { res.sendFile(path.join(dist, 'index.html')); });
}

// Without an explicit PORT, step past ports that another program (or another TapReflex) is using.
const lastPort = fixedPort ?? port + 10;
http.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  if (port >= lastPort) {
    console.error(`Port ${port} is already in use. Close the other program or set PORT to a free port.`);
    process.exit(1);
  }
  console.log(`Port ${port} is already in use, trying ${port + 1}...`);
  http.listen(++port);
});
http.on('listening', () => {
  console.log(`\n  TapReflex is running!\n\n  This computer:  http://localhost:${port}`);
  for (const ip of lanAddresses()) console.log(`  Phones (Wi-Fi): http://${ip}:${port}`);
  console.log();
});
http.listen(port);

let closing = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(0), 3000).unref();
    void shutdown().finally(() => process.exit(0));
  });
}
