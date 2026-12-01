import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const DEFAULT_PORT = 3001;
const DEFAULT_CLIENT_ORIGIN = 'http://localhost:5173';
export const ROOT_ENV_PATH = fileURLToPath(
  new URL('../../../.env', import.meta.url),
);

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const postgresUrlSchema = (name: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .url(`${name} must be a valid URL`)
      .refine(
        (value) =>
          value.startsWith('postgres://') || value.startsWith('postgresql://'),
        `${name} must use postgres:// or postgresql://`,
      )
      .optional(),
  );

export const envSchema = z.object({
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(['development', 'test', 'production']).default('development'),
  ),
  PORT: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number()
      .int('PORT must be an integer')
      .min(1, 'PORT must be between 1 and 65535')
      .max(65535, 'PORT must be between 1 and 65535')
      .default(DEFAULT_PORT),
  ),
  CLIENT_ORIGIN: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .url('CLIENT_ORIGIN must be a valid URL')
      .refine(
        (value) => value.startsWith('http://') || value.startsWith('https://'),
        'CLIENT_ORIGIN must use http:// or https://',
      )
      .default(DEFAULT_CLIENT_ORIGIN),
  ),
  DATABASE_URL: postgresUrlSchema('DATABASE_URL'),
  DIRECT_URL: postgresUrlSchema('DIRECT_URL'),
});

export type EnvConfig = z.infer<typeof envSchema>;

/**
 * Pure environment validator. Does not read files, log, or exit the process.
 * Error messages intentionally include only field names and reasons, never raw values.
 */
export function parseEnv(
  rawEnv: Record<string, string | undefined>,
): EnvConfig {
  const result = envSchema.safeParse(rawEnv);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const key = issue.path.length > 0 ? issue.path.join('.') : 'env';
        return `${key}: ${issue.message}`;
      })
      .join('; ');

    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return result.data;
}

/**
 * Loads the specified .env file (defaulting to the module-relative root .env, if present)
 * without overwriting existing process env vars, then validates and returns the server configuration.
 */
export function loadServerEnv(envFilePath: string = ROOT_ENV_PATH): EnvConfig {
  if (existsSync(envFilePath)) {
    process.loadEnvFile(envFilePath);
  }

  return parseEnv(process.env);
}
