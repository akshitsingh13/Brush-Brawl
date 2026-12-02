import { describe, expect, it } from 'vitest';
import {
  GUEST_PREFERENCES_STORAGE_KEY,
  clearGuestPreferences,
  readGuestPreferences,
  writeGuestPreferences,
} from '../src/features/guest/guestPreferences.js';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('guestPreferences', () => {
  it('writes and reads only validated { username, avatar } preferences', () => {
    const storage = createMemoryStorage();

    writeGuestPreferences({ username: 'Artist_1', avatar: 'palette' }, storage);

    const raw = storage.getItem(GUEST_PREFERENCES_STORAGE_KEY);
    expect(raw).toBe(
      JSON.stringify({ username: 'Artist_1', avatar: 'palette' }),
    );
    expect(readGuestPreferences(storage)).toEqual({
      username: 'Artist_1',
      avatar: 'palette',
    });

    clearGuestPreferences(storage);
    expect(readGuestPreferences(storage)).toEqual({});
  });

  it('gracefully ignores corrupted JSON or invalid preference fields', () => {
    const storage = createMemoryStorage();

    storage.setItem(GUEST_PREFERENCES_STORAGE_KEY, '{invalid-json');
    expect(readGuestPreferences(storage)).toEqual({});

    storage.setItem(
      GUEST_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        username: 'ab',
        avatar: 'unknown_avatar',
        token: 'should-never-be-read',
      }),
    );
    expect(readGuestPreferences(storage)).toEqual({});

    storage.setItem(
      GUEST_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        username: 'Valid_User',
        avatar: 'invalid',
      }),
    );
    expect(readGuestPreferences(storage)).toEqual({
      username: 'Valid_User',
    });
  });

  it('handles unavailable or throwing localStorage gracefully', () => {
    const throwingStorage = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {
        throw new Error('SecurityError');
      },
    } as unknown as Storage;

    expect(() =>
      writeGuestPreferences(
        { username: 'Artist_1', avatar: 'brush' },
        throwingStorage,
      ),
    ).not.toThrow();
    expect(readGuestPreferences(throwingStorage)).toEqual({});
    expect(() => clearGuestPreferences(throwingStorage)).not.toThrow();
  });
});
