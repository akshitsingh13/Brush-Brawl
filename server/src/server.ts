import { createServer } from 'node:http';
import { createApp } from './app.js';
import { createSocketServer } from './sockets/index.js';

const DEFAULT_PORT = 3001;
const SHUTDOWN_TIMEOUT_MS = 10_000;

function resolvePort(rawPort: string | undefined): number {
  if (!rawPort) {
    return DEFAULT_PORT;
  }

  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    return DEFAULT_PORT;
  }

  return parsed;
}

const port = resolvePort(process.env.PORT);
const app = createApp();
const httpServer = createServer(app);
const io = createSocketServer(httpServer);

let isShuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.info(`[server] received ${signal}, shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[server] graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  io.close(() => {
    if (!httpServer.listening) {
      clearTimeout(forceExitTimer);
      console.info('[server] shutdown complete');
      process.exit(0);
    }

    httpServer.close((err) => {
      clearTimeout(forceExitTimer);
      if (err) {
        console.error('[server] error closing HTTP server:', err);
        process.exit(1);
      }

      console.info('[server] shutdown complete');
      process.exit(0);
    });
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

httpServer.listen(port, () => {
  console.info(`[server] listening on http://localhost:${port}`);
});
