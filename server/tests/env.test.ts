import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT_ENV_PATH, loadServerEnv, parseEnv } from '../dist/config/env.js';

const ENV_KEYS = ['NODE_ENV', 'PORT', 'CLIENT_ORIGIN'] as const;

function withCleanProcessEnv(fn: () => void): void {
  const snapshot = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    snapshot.set(key, process.env[key]);
    delete process.env[key];
  }

  try {
    fn();
  } finally {
    for (const key of ENV_KEYS) {
      const original = snapshot.get(key);
      if (original === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = original;
      }
    }
  }
}

function expectParseEnvToThrowWithoutLeaking(
  input: Record<string, string | undefined>,
  fieldPattern: RegExp,
  secretStrings: string[],
): void {
  try {
    parseEnv(input);
    expect.unreachable('Expected parseEnv to throw');
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).toMatch(fieldPattern);
    for (const secret of secretStrings) {
      expect(message.includes(secret)).toBe(false);
    }
  }
}

describe('parseEnv', () => {
  it('applies defaults when environment variables are omitted or empty', () => {
    const emptyResult = parseEnv({});
    expect(emptyResult).toEqual({
      NODE_ENV: 'development',
      PORT: 3001,
      CLIENT_ORIGIN: 'http://localhost:5173',
    });

    const blankResult = parseEnv({
      NODE_ENV: '',
      PORT: '  ',
      CLIENT_ORIGIN: '',
    });
    expect(blankResult).toEqual({
      NODE_ENV: 'development',
      PORT: 3001,
      CLIENT_ORIGIN: 'http://localhost:5173',
    });
  });

  it('accepts valid overrides for NODE_ENV, PORT, and CLIENT_ORIGIN', () => {
    const result = parseEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      CLIENT_ORIGIN: 'https://draw-battle.example.com',
      DATABASE_URL: 'postgresql://user:pass@localhost:6543/postgres',
      DIRECT_URL: 'postgres://user:pass@localhost:5432/postgres',
    });

    expect(result).toEqual({
      NODE_ENV: 'production',
      PORT: 8080,
      CLIENT_ORIGIN: 'https://draw-battle.example.com',
      DATABASE_URL: 'postgresql://user:pass@localhost:6543/postgres',
      DIRECT_URL: 'postgres://user:pass@localhost:5432/postgres',
    });
  });

  it('rejects invalid DATABASE_URL and DIRECT_URL without echoing credentials', () => {
    const secretDbUrl =
      'mysql://admin:super-secret-password@db.internal:3306/app';
    expectParseEnvToThrowWithoutLeaking(
      { DATABASE_URL: secretDbUrl },
      /DATABASE_URL/,
      ['super-secret-password', secretDbUrl],
    );

    const badDirectUrl = 'not-a-url-secret-token';
    expectParseEnvToThrowWithoutLeaking(
      { DIRECT_URL: badDirectUrl },
      /DIRECT_URL/,
      [badDirectUrl],
    );
  });

  it('rejects invalid PORT values without echoing raw input', () => {
    for (const badPort of ['invalid-secret-port', '0', '65536', '3001.5']) {
      expectParseEnvToThrowWithoutLeaking({ PORT: badPort }, /PORT/, [badPort]);
    }
  });

  it('rejects invalid NODE_ENV and CLIENT_ORIGIN without echoing raw input', () => {
    const badEnvValue = 'staging-secret-value';
    expectParseEnvToThrowWithoutLeaking({ NODE_ENV: badEnvValue }, /NODE_ENV/, [
      badEnvValue,
    ]);

    const badOriginValue = 'ftp://secret-internal-host.local';
    expectParseEnvToThrowWithoutLeaking(
      { CLIENT_ORIGIN: badOriginValue },
      /CLIENT_ORIGIN/,
      [badOriginValue],
    );
  });
});

describe('loadServerEnv', () => {
  it('loads a temporary .env file regardless of current working directory', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'draw-battle-env-'));
    const tempEnvPath = join(tempDir, '.env.test');
    const originalCwd = process.cwd();

    writeFileSync(
      tempEnvPath,
      [
        'NODE_ENV=production',
        'PORT=4123',
        'CLIENT_ORIGIN=https://temp.example.com',
      ].join('\n'),
      'utf8',
    );

    try {
      withCleanProcessEnv(() => {
        process.chdir(tmpdir());
        const loaded = loadServerEnv(tempEnvPath);
        expect(loaded).toEqual({
          NODE_ENV: 'production',
          PORT: 4123,
          CLIENT_ORIGIN: 'https://temp.example.com',
        });
      });
    } finally {
      process.chdir(originalCwd);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('gives existing process.env values precedence over values in the .env file', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'draw-battle-env-'));
    const tempEnvPath = join(tempDir, '.env.test');

    writeFileSync(
      tempEnvPath,
      [
        'NODE_ENV=production',
        'PORT=4123',
        'CLIENT_ORIGIN=https://file.example.com',
      ].join('\n'),
      'utf8',
    );

    try {
      withCleanProcessEnv(() => {
        process.env.NODE_ENV = 'test';
        process.env.PORT = '4999';

        const loaded = loadServerEnv(tempEnvPath);
        expect(loaded).toEqual({
          NODE_ENV: 'test',
          PORT: 4999,
          CLIENT_ORIGIN: 'https://file.example.com',
        });
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('resolves ROOT_ENV_PATH relative to the module rather than process.cwd()', () => {
    const originalCwd = process.cwd();
    try {
      process.chdir(tmpdir());
      expect(ROOT_ENV_PATH.endsWith(`${sep}.env`)).toBe(true);
      expect(ROOT_ENV_PATH.includes(`${sep}server${sep}`)).toBe(false);
    } finally {
      process.chdir(originalCwd);
    }
  });
});
