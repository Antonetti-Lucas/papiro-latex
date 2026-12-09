// Entry point for development (npm run dev). The desktop app calls startServer itself.
import { startServer } from './start';

const app = await startServer({ port: Number(process.env.LATEXAPP_PORT ?? 3210) });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
