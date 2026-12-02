import { expect, test, type Page } from '@playwright/test';

async function evaluateWithReloadRetry<T>(
  page: Page,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await page.evaluate(fn);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('Execution context was destroyed')
    ) {
      await page.waitForLoadState('load');
      return await page.evaluate(fn);
    }
    throw error;
  }
}

test('verifies browser HTTP /health, unauthenticated Socket.IO rejection, and authenticated handshake through Vite proxy', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });

  page.on('pageerror', (error) => {
    pageErrors.push(error.message);
  });

  await page.goto('/');

  // 1. Public /health check
  const health = await evaluateWithReloadRetry(page, async () => {
    const { fetchHealth } = await import('/src/services/api.ts');
    return fetchHealth();
  });

  expect(health.status).toBe('ok');
  expect(health.service).toBe('draw-battle-server');
  expect(typeof health.timestamp).toBe('string');
  expect(health.timestamp.length).toBeGreaterThan(0);

  // 2. Unauthenticated Socket.IO handshake must be rejected
  const unauthError = await evaluateWithReloadRetry(page, async () => {
    const { createClientSocket } = await import('/src/socket/socket.ts');
    const socket = createClientSocket();

    try {
      return await new Promise<string>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          reject(new Error('Timed out waiting for connect_error'));
        }, 5000);

        socket.once('connect', () => {
          window.clearTimeout(timer);
          reject(new Error('Expected unauthenticated socket to be rejected'));
        });

        socket.once('connect_error', (err) => {
          window.clearTimeout(timer);
          resolve(err.message);
        });

        socket.connect();
      });
    } finally {
      socket.disconnect();
    }
  });

  expect(unauthError).toBe('UNAUTHORIZED');

  // 3. Create a guest session, then verify authenticated Socket.IO handshake
  const socketResult = await evaluateWithReloadRetry(page, async () => {
    const { createGuestSession } = await import('/src/services/api.ts');
    const { createClientSocket } = await import('/src/socket/socket.ts');

    await createGuestSession({
      username: `Conn_${Date.now().toString().slice(-5)}`,
      avatar: 'brush',
    });

    const socket = createClientSocket();

    const waitForEvent = (eventName: 'connect' | 'disconnect') =>
      new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          reject(new Error(`Timed out waiting for socket ${eventName} event`));
        }, 5000);

        socket.once(eventName, () => {
          window.clearTimeout(timer);
          resolve();
        });
      });

    try {
      const connectPromise = waitForEvent('connect');
      socket.connect();
      await connectPromise;

      const connected = socket.connected;
      const socketId = socket.id ?? '';

      const disconnectPromise = waitForEvent('disconnect');
      socket.disconnect();
      await disconnectPromise;

      return {
        connected,
        socketId,
        connectedAfterDisconnect: socket.connected,
      };
    } finally {
      socket.disconnect();
    }
  });

  expect(socketResult.connected).toBe(true);
  expect(socketResult.socketId.length).toBeGreaterThan(0);
  expect(socketResult.connectedAfterDisconnect).toBe(false);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
