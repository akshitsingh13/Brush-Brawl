import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import {
  ROOT_ENV_PATH,
  loadServerEnv,
  parseEnv,
} from '../dist/config/env.js';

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

describe('parseEnv', () => {
  it('applies defaults when environment variables are omitted or empty', () => {
    const emptyResult = parseEnv({});
    assert.deepEqual(emptyResult, {
      NODE_ENV: 'development',
      PORT: 3001,
      CLIENT_ORIGIN: 'http://localhost:5173',
    });

    const blankResult = parseEnv({
      NODE_ENV: '',
      PORT: '  ',
      CLIENT_ORIGIN: '',
    });
    assert.deepEqual(blankResult, {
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

    assert.deepEqual(result, {
      NODE_ENV: 'production',
      PORT: 8080,
      CLIENT_ORIGIN: 'https://draw-battle.example.com',
      DATABASE_URL: 'postgresql://user:pass@localhost:6543/postgres',
      DIRECT_URL: 'postgres://user:pass@localhost:5432/postgres',
    });
  });

  it('rejects invalid DATABASE_URL and DIRECT_URL without echoing credentials', () => {
    const secretDbUrl = 'mysql://admin:super-secret-password@db.internal:3306/app';
    assert.throws(
      () => parseEnv({ DATABASE_URL: secretDbUrl }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /DATABASE_URL/);
        assert.equal(err.message.includes('super-secret-password'), false);
        assert.equal(err.message.includes(secretDbUrl), false);
        return true;
      },
    );

    const badDirectUrl = 'not-a-url-secret-token';
    assert.throws(
      () => parseEnv({ DIRECT_URL: badDirectUrl }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /DIRECT_URL/);
        assert.equal(err.message.includes(badDirectUrl), false);
        return true;
      },
    );
  });

  it('rejects invalid PORT values without echoing raw input', () => {
    for (const badPort of ['invalid-secret-port', '0', '65536', '3001.5']) {
      assert.throws(
        () => parseEnv({ PORT: badPort }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /PORT/);
          assert.equal(err.message.includes(badPort), false);
          return true;
        },
      );
    }
  });

  it('rejects invalid NODE_ENV and CLIENT_ORIGIN without echoing raw input', () => {
    const badEnvValue = 'staging-secret-value';
    assert.throws(
      () => parseEnv({ NODE_ENV: badEnvValue }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /NODE_ENV/);
        assert.equal(err.message.includes(badEnvValue), false);
        return true;
      },
    );

    const badOriginValue = 'ftp://secret-internal-host.local';
    assert.throws(
      () => parseEnv({ CLIENT_ORIGIN: badOriginValue }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /CLIENT_ORIGIN/);
        assert.equal(err.message.includes(badOriginValue), false);
        return true;
      },
    );
  });
});

describe('loadServerEnv', { concurrency: false }, () => {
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
        assert.deepEqual(loaded, {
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
        assert.deepEqual(loaded, {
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
      assert.equal(ROOT_ENV_PATH.endsWith(`${sep}.env`), true);
      assert.equal(ROOT_ENV_PATH.includes(`${sep}server${sep}`), false);
    } finally {
      process.chdir(originalCwd);
    }
  });
});
