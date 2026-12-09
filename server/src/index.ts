// Entry point for development (npm run dev). The desktop app calls startServer itself.
import { startServer } from './start';

const app = await startServer({ port: Number(process.env.LATEXAPP_PORT ?? 3210) });

// Closing takes the last snapshot, so every way of stopping goes through it.
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void app.close().then(() => process.exit(0));
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(signal, stop);
// Sent by scripts/dev.mjs: Windows cannot deliver a signal to a child process.
process.on('message', (message) => {
  if (message === 'shutdown') stop();
});
if (process.send) process.once('disconnect', stop);
