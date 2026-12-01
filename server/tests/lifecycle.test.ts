import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createServer } from 'node:net';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { healthResponseSchema } from '@draw-battle/shared';
import { afterEach, describe, expect, it } from 'vitest';

const SERVER_ENTRY = fileURLToPath(
  new URL('../dist/server.js', import.meta.url),
);
const STARTUP_TIMEOUT_MS = 5_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;

type ServerChild = ChildProcessByStdio<null, Readable, Readable>;

async function getAvailablePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (!address || typeof address === 'string') {
        probe.close(() =>
          reject(new Error('Failed to allocate an ephemeral port')),
        );
        return;
      }
      const { port } = address;
      probe.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

describe('server process lifecycle', () => {
  let activeChild: ServerChild | null = null;

  afterEach(async () => {
    const child = activeChild;
    activeChild = null;

    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 2_000);
      killTimer.unref();

      child.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  });

  it('starts without database credentials, serves GET /health, and exits 0 on SIGTERM', async () => {
    const port = await getAvailablePort();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      CLIENT_ORIGIN: 'http://localhost:5173',
    };
    delete env.DATABASE_URL;
    delete env.DIRECT_URL;

    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChild = child;

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Server did not become ready within ${STARTUP_TIMEOUT_MS}ms.\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          ),
        );
      }, STARTUP_TIMEOUT_MS);

      const onData = () => {
        if (stdout.includes(`listening on http://localhost:${port}`)) {
          cleanup();
          resolve();
        }
      };

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup();
        reject(
          new Error(
            `Server exited prematurely (code=${code}, signal=${signal}).\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          ),
        );
      };

      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };

      const cleanup = () => {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        child.off('exit', onExit);
        child.off('error', onError);
      };

      child.stdout.on('data', onData);
      child.once('exit', onExit);
      child.once('error', onError);
      onData();
    });

    const response = await fetch(`http://127.0.0.1:${port}/health`);
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    const parsed = healthResponseSchema.parse(body);
    expect(parsed.status).toBe('ok');
    expect(parsed.service).toBe('draw-battle-server');

    const exitResult = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Server did not exit within ${SHUTDOWN_TIMEOUT_MS}ms after SIGTERM.\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          ),
        );
      }, SHUTDOWN_TIMEOUT_MS);

      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });

      const sent = child.kill('SIGTERM');
      if (!sent) {
        clearTimeout(timer);
        reject(new Error('Failed to send SIGTERM to server process'));
      }
    });

    expect(exitResult.code).toBe(0);
    expect(exitResult.signal).toBeNull();
  });
});
