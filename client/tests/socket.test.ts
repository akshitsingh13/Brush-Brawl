import { afterEach, describe, expect, it } from 'vitest';
import { Socket } from 'socket.io-client';
import { createClientSocket } from '../src/socket/socket.js';

describe('createClientSocket', () => {
  const createdSockets: Socket[] = [];

  afterEach(() => {
    while (createdSockets.length > 0) {
      const socket = createdSockets.pop();
      socket?.disconnect();
    }
  });

  it('returns a Socket.IO client instance', () => {
    const socket = createClientSocket();
    createdSockets.push(socket);

    expect(socket).toBeInstanceOf(Socket);
    expect(typeof socket.connect).toBe('function');
    expect(typeof socket.disconnect).toBe('function');
  });

  it('is initially disconnected because autoConnect is false', () => {
    const socket = createClientSocket();
    createdSockets.push(socket);

    expect(socket.connected).toBe(false);
    expect(socket.active).toBe(false);
  });

  it('supports explicit disconnect without leaving open resources', () => {
    const socket = createClientSocket();
    createdSockets.push(socket);

    const disconnected = socket.disconnect();

    expect(disconnected).toBe(socket);
    expect(socket.connected).toBe(false);
    expect(socket.active).toBe(false);
  });
});
