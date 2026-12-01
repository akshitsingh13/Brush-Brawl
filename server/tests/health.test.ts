import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { healthResponseSchema } from '@draw-battle/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../dist/app.js';
import {
  createSocketServer,
  type TypedSocketServer,
} from '../dist/sockets/index.js';

const ALLOWED_ORIGIN = 'http://localhost:5173';

describe('GET /health backend integration', () => {
  let activeHttpServer: HttpServer | null = null;
  let activeIo: TypedSocketServer | null = null;

  async function startTestServer(): Promise<{ baseUrl: string }> {
    const app = createApp({ clientOrigin: ALLOWED_ORIGIN });
    const httpServer = createServer(app);
    activeHttpServer = httpServer;

    const io = createSocketServer(httpServer, { clientOrigin: ALLOWED_ORIGIN });
    activeIo = io;

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        httpServer.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        httpServer.off('error', onError);
        resolve();
      };

      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(0, '127.0.0.1');
    });

    const address = httpServer.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
    };
  }

  afterEach(async () => {
    const io = activeIo;
    const httpServer = activeHttpServer;
    activeIo = null;
    activeHttpServer = null;

    const wasListening = Boolean(httpServer?.listening);

    if (io) {
      await new Promise<void>((resolve, reject) => {
        io.close((err) => {
          if (
            err &&
            (wasListening ||
              (err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING')
          ) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    } else if (httpServer && wasListening) {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('returns HTTP 200 with a valid HealthResponse payload and CORS headers for CLIENT_ORIGIN', async () => {
    const server = await startTestServer();

    const response = await fetch(`${server.baseUrl}/health`, {
      headers: {
        Origin: ALLOWED_ORIGIN,
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(
      ALLOWED_ORIGIN,
    );
    expect(response.headers.get('vary')).toBe('Origin');

    const body: unknown = await response.json();
    const parsed = healthResponseSchema.parse(body);
    expect(parsed.status).toBe('ok');
    expect(parsed.service).toBe('draw-battle-server');
  });

  it('handles OPTIONS preflight for CLIENT_ORIGIN and sets Vary: Origin for disallowed origins', async () => {
    const server = await startTestServer();

    const preflight = await fetch(`${server.baseUrl}/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: ALLOWED_ORIGIN,
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(
      ALLOWED_ORIGIN,
    );
    expect(preflight.headers.get('vary')).toBe('Origin');

    const disallowed = await fetch(`${server.baseUrl}/health`, {
      headers: {
        Origin: 'http://evil.example.com',
      },
    });
    expect(disallowed.status).toBe(200);
    expect(disallowed.headers.get('access-control-allow-origin')).toBeNull();
    expect(disallowed.headers.get('vary')).toBe('Origin');
  });
});
