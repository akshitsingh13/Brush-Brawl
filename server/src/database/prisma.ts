import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../generated/prisma/client.js';

let poolInstance: Pool | null = null;
let prismaInstance: PrismaClient | null = null;

/**
 * Lazily initializes and returns the singleton PrismaClient backed by pg.Pool
 * using DATABASE_URL exclusively. Never called during /health or startup.
 */
export function getPrismaClient(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
): PrismaClient {
  if (prismaInstance) {
    return prismaInstance;
  }

  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is required before accessing the database.',
    );
  }

  poolInstance = new Pool({ connectionString: databaseUrl });
  const adapter = new PrismaPg(poolInstance);
  prismaInstance = new PrismaClient({ adapter });

  return prismaInstance;
}

/**
 * Cleanly disconnects PrismaClient and the underlying pg.Pool if initialized.
 */
export async function disconnectPrisma(): Promise<void> {
  const prisma = prismaInstance;
  const pool = poolInstance;
  prismaInstance = null;
  poolInstance = null;

  try {
    if (prisma) {
      await prisma.$disconnect();
    }
  } finally {
    if (pool) {
      await pool.end();
    }
  }
}
