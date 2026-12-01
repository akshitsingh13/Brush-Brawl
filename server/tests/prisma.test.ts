import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockPoolEnd,
  mockPrismaDisconnect,
  poolConstructorCalls,
  adapterConstructorCalls,
  clientConstructorCalls,
} = vi.hoisted(() => ({
  mockPoolEnd: vi.fn<() => Promise<void>>(),
  mockPrismaDisconnect: vi.fn<() => Promise<void>>(),
  poolConstructorCalls: [] as Array<{ connectionString: string }>,
  adapterConstructorCalls: [] as unknown[],
  clientConstructorCalls: [] as unknown[],
}));

vi.mock('pg', () => {
  class MockPool {
    end = mockPoolEnd;
    constructor(options: { connectionString: string }) {
      poolConstructorCalls.push(options);
    }
  }
  return { Pool: MockPool };
});

vi.mock('@prisma/adapter-pg', () => {
  class MockPrismaPg {
    pool: unknown;
    constructor(pool: unknown) {
      this.pool = pool;
      adapterConstructorCalls.push(pool);
    }
  }
  return { PrismaPg: MockPrismaPg };
});

vi.mock('../dist/generated/prisma/client.js', () => {
  class MockPrismaClient {
    $disconnect = mockPrismaDisconnect;
    options: unknown;
    constructor(options: unknown) {
      this.options = options;
      clientConstructorCalls.push(options);
    }
  }
  return { PrismaClient: MockPrismaClient };
});

import { disconnectPrisma, getPrismaClient } from '../dist/database/prisma.js';

describe('database/prisma', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;

  beforeEach(async () => {
    delete process.env.DATABASE_URL;
    await disconnectPrisma();
    vi.clearAllMocks();
    mockPoolEnd.mockResolvedValue(undefined);
    mockPrismaDisconnect.mockResolvedValue(undefined);
    poolConstructorCalls.length = 0;
    adapterConstructorCalls.length = 0;
    clientConstructorCalls.length = 0;
  });

  afterEach(async () => {
    await disconnectPrisma().catch(() => undefined);
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  it('throws when DATABASE_URL is missing', () => {
    expect(() => getPrismaClient(undefined)).toThrow(
      'DATABASE_URL is required before accessing the database.',
    );
    expect(poolConstructorCalls).toHaveLength(0);
    expect(clientConstructorCalls).toHaveLength(0);
  });

  it('disconnectPrisma is a safe no-op before initialization', async () => {
    await expect(disconnectPrisma()).resolves.toBeUndefined();
    expect(mockPrismaDisconnect).not.toHaveBeenCalled();
    expect(mockPoolEnd).not.toHaveBeenCalled();
  });

  it('creates a client when given a connection string and reuses the singleton', () => {
    const url = 'postgresql://user:pass@localhost:6543/postgres';
    const first = getPrismaClient(url);
    const second = getPrismaClient(url);

    expect(first).toBe(second);
    expect(poolConstructorCalls).toEqual([{ connectionString: url }]);
    expect(adapterConstructorCalls).toHaveLength(1);
    expect(clientConstructorCalls).toHaveLength(1);
  });

  it('disconnects PrismaClient and ends pg.Pool on normal disconnect', async () => {
    getPrismaClient('postgresql://user:pass@localhost:6543/postgres');

    await disconnectPrisma();

    expect(mockPrismaDisconnect).toHaveBeenCalledTimes(1);
    expect(mockPoolEnd).toHaveBeenCalledTimes(1);
  });

  it('still calls pg.Pool.end() and resets singletons if $disconnect() rejects', async () => {
    getPrismaClient('postgresql://user:pass@localhost:6543/postgres');
    mockPrismaDisconnect.mockRejectedValueOnce(new Error('disconnect failed'));

    await expect(disconnectPrisma()).rejects.toThrow('disconnect failed');
    expect(mockPrismaDisconnect).toHaveBeenCalledTimes(1);
    expect(mockPoolEnd).toHaveBeenCalledTimes(1);

    // Confirm singleton was reset even after the failed $disconnect()
    await expect(disconnectPrisma()).resolves.toBeUndefined();
    expect(mockPoolEnd).toHaveBeenCalledTimes(1);
  });

  it('creates a fresh client after disconnect', async () => {
    const url = 'postgresql://user:pass@localhost:6543/postgres';
    const first = getPrismaClient(url);

    await disconnectPrisma();

    const second = getPrismaClient(url);
    expect(second).not.toBe(first);
    expect(poolConstructorCalls).toHaveLength(2);
    expect(clientConstructorCalls).toHaveLength(2);
  });
});
