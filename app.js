// Startup file for cPanel's "Setup Node.js App". cPanel loads it with require(), so it imports the ES module server.
process.env.TRUST_PROXY ??= '1'; // cPanel's web server sits in front of the game
import('./server/index.mjs').catch((err) => {
  console.error(err);
  process.exit(1);
});
