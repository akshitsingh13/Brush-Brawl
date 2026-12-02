import { describe, expect, it } from 'vitest';
import {
  MATCH_STATUSES,
  PRESET_AVATARS,
  avatarSchema,
  createValidationErrorResponse,
  formatZodIssues,
  guestSessionResponseSchema,
  joinRequestResponseSchema,
  matchStatusSchema,
  roomCodeSchema,
  roomSettingsSchema,
  roomStateSchema,
  usernameSchema,
} from '../dist/index.js';

describe('usernameSchema', () => {
  it('accepts valid 3-16 character alphanumeric and underscore usernames', () => {
    for (const valid of ['abc', 'Player_1', 'A_2_c_4567890123']) {
      const result = usernameSchema.safeParse(valid);
      expect(result.success, `Expected "${valid}" to be valid`).toBe(true);
      expect(result.data).toBe(valid);
    }
  });

  it('rejects usernames that are too short, too long, or contain invalid characters', () => {
    for (const invalid of [
      '',
      'ab',
      'a'.repeat(17),
      'user name',
      'user-1',
      'user!',
    ]) {
      const result = usernameSchema.safeParse(invalid);
      expect(result.success, `Expected "${invalid}" to be invalid`).toBe(false);
    }
  });
});

describe('roomCodeSchema', () => {
  it('accepts valid 6-character codes and normalizes lowercase input', () => {
    const upper = roomCodeSchema.safeParse('ABCD23');
    expect(upper.success).toBe(true);
    expect(upper.data).toBe('ABCD23');

    const lower = roomCodeSchema.safeParse(' abcd23 ');
    expect(lower.success).toBe(true);
    expect(lower.data).toBe('ABCD23');
  });

  it('rejects ambiguous characters (O, 0, I, 1) and invalid lengths', () => {
    for (const invalid of [
      'ABCDO2',
      'ABCD02',
      'ABCDI2',
      'ABCD12',
      'ABC23',
      'ABCD234',
      'ABCD2$',
    ]) {
      const result = roomCodeSchema.safeParse(invalid);
      expect(result.success, `Expected "${invalid}" to be invalid`).toBe(false);
    }
  });
});

describe('roomSettingsSchema', () => {
  it('accepts valid difficulty, round count, and duration bounds', () => {
    for (const valid of [
      { difficulty: 'easy', rounds: 3, roundDurationSeconds: 30 },
      { difficulty: 'medium', rounds: 5, roundDurationSeconds: 120 },
      { difficulty: 'hard', rounds: 3, roundDurationSeconds: 300 },
    ]) {
      const result = roomSettingsSchema.safeParse(valid);
      expect(result.success).toBe(true);
    }
  });

  it('rejects invalid difficulty, round counts, or out-of-range/non-integer durations', () => {
    for (const invalid of [
      { difficulty: 'extreme', rounds: 3, roundDurationSeconds: 60 },
      { difficulty: 'easy', rounds: 4, roundDurationSeconds: 60 },
      { difficulty: 'medium', rounds: 3, roundDurationSeconds: 29 },
      { difficulty: 'medium', rounds: 3, roundDurationSeconds: 301 },
      { difficulty: 'hard', rounds: 5, roundDurationSeconds: 60.5 },
    ]) {
      const result = roomSettingsSchema.safeParse(invalid);
      expect(result.success).toBe(false);
    }
  });
});

describe('Zod error conversion helpers', () => {
  it('formats flat and nested validation paths into ValidationIssue[] and ApiErrorResponse', () => {
    const flatResult = usernameSchema.safeParse('a');
    expect(flatResult.success).toBe(false);
    if (flatResult.success) {
      return;
    }
    const flatIssues = formatZodIssues(flatResult.error);
    expect(flatIssues.length).toBe(1);
    expect(flatIssues[0]?.path).toBe('');
    expect(typeof flatIssues[0]?.message).toBe('string');
    expect(typeof flatIssues[0]?.code).toBe('string');

    const nestedResult = roomStateSchema.safeParse({
      id: 'room-1',
      code: 'ABCD23',
      status: 'LOBBY',
      settings: { difficulty: 'easy', rounds: 3, roundDurationSeconds: 10 },
      players: [
        {
          guestId: 'guest-1',
          username: '!',
          avatar: 'brush',
          isHost: true,
          isReady: false,
          connectionStatus: 'connected',
          score: 0,
        },
      ],
      hostId: 'guest-1',
      joinOpen: true,
      createdAt: '2026-12-01T19:00:00.000Z',
    });

    expect(nestedResult.success).toBe(false);
    if (nestedResult.success) {
      return;
    }
    const response = createValidationErrorResponse(
      nestedResult.error,
      'Invalid room payload',
    );
    expect(response.error.code).toBe('VALIDATION_ERROR');
    expect(response.error.message).toBe('Invalid room payload');
    const paths = response.error.details?.map((issue) => issue.path) ?? [];
    expect(paths.includes('settings.roundDurationSeconds')).toBe(true);
    expect(paths.includes('players.0.username')).toBe(true);
  });
});

describe('roomStateSchema invariants', () => {
  const baseRoom = {
    id: 'room-1',
    code: 'ABCD23',
    status: 'LOBBY' as const,
    settings: {
      difficulty: 'medium' as const,
      rounds: 3 as const,
      roundDurationSeconds: 60,
    },
    players: [
      {
        guestId: 'guest-1',
        username: 'Host_1',
        avatar: 'palette',
        isHost: true,
        isReady: false,
        connectionStatus: 'connected' as const,
        score: 0,
      },
      {
        guestId: 'guest-2',
        username: 'Guest_2',
        avatar: 'pencil',
        isHost: false,
        isReady: true,
        connectionStatus: 'connected' as const,
        score: 0,
      },
    ],
    hostId: 'guest-1',
    joinOpen: true,
    createdAt: '2026-12-01T19:00:00.000Z',
  };

  it('accepts a valid room state with unique guestIds and a single matching host', () => {
    const result = roomStateSchema.safeParse(baseRoom);
    expect(result.success).toBe(true);
  });

  it('rejects duplicate guestIds in players', () => {
    const result = roomStateSchema.safeParse({
      ...baseRoom,
      players: [
        baseRoom.players[0],
        { ...baseRoom.players[1], guestId: 'guest-1', isHost: false },
      ],
    });
    expect(result.success).toBe(false);
    const paths =
      result.error?.issues.map((issue) => issue.path.join('.')) ?? [];
    expect(paths.includes('players.1.guestId')).toBe(true);
  });

  it('rejects when hostId does not match a player with isHost true', () => {
    const missingHost = roomStateSchema.safeParse({
      ...baseRoom,
      hostId: 'guest-99',
    });
    expect(missingHost.success).toBe(false);
    if (!missingHost.success) {
      expect(
        missingHost.error.issues.some(
          (issue) => issue.path.join('.') === 'hostId',
        ),
      ).toBe(true);
    }

    const hostFlagFalse = roomStateSchema.safeParse({
      ...baseRoom,
      players: [{ ...baseRoom.players[0], isHost: false }, baseRoom.players[1]],
    });
    expect(hostFlagFalse.success).toBe(false);
    if (!hostFlagFalse.success) {
      expect(
        hostFlagFalse.error.issues.some(
          (issue) => issue.path.join('.') === 'players.0.isHost',
        ),
      ).toBe(true);
    }
  });

  it('rejects when another player is also marked as host', () => {
    const twoHosts = roomStateSchema.safeParse({
      ...baseRoom,
      players: [baseRoom.players[0], { ...baseRoom.players[1], isHost: true }],
    });
    expect(twoHosts.success).toBe(false);
    if (!twoHosts.success) {
      expect(
        twoHosts.error.issues.some(
          (issue) => issue.path.join('.') === 'players.1.isHost',
        ),
      ).toBe(true);
    }
  });

  it('accepts all documented match statuses including INTERRUPTED', () => {
    expect(MATCH_STATUSES.includes('INTERRUPTED')).toBe(true);
    for (const status of MATCH_STATUSES) {
      expect(matchStatusSchema.safeParse(status).success).toBe(true);
    }
    expect(matchStatusSchema.safeParse('UNKNOWN_STATUS').success).toBe(false);
  });
});

describe('avatarSchema', () => {
  it('accepts all eight approved preset avatar IDs', () => {
    expect(PRESET_AVATARS).toHaveLength(8);
    for (const avatar of PRESET_AVATARS) {
      const result = avatarSchema.safeParse(avatar);
      expect(result.success, `Expected "${avatar}" to be valid`).toBe(true);
      expect(result.data).toBe(avatar);
    }
  });

  it('rejects unknown avatar IDs', () => {
    for (const invalid of ['unknown', '', 'brush ', 'ROBOT']) {
      const result = avatarSchema.safeParse(invalid);
      expect(result.success, `Expected "${invalid}" to be invalid`).toBe(false);
    }
  });
});

describe('guestSessionResponseSchema', () => {
  it('accepts a valid guest identity', () => {
    const result = guestSessionResponseSchema.safeParse({
      guest: {
        guestId: 'guest_123',
        username: 'Artist_1',
        avatar: 'brush',
      },
    });
    expect(result.success).toBe(true);
  });

  it('accepts guest: null when no active session exists', () => {
    const result = guestSessionResponseSchema.safeParse({ guest: null });
    expect(result.success).toBe(true);
  });

  it('rejects invalid session response structures', () => {
    for (const invalid of [
      {},
      { guest: undefined },
      { guest: { guestId: 'guest_123', username: 'ab', avatar: 'brush' } },
      {
        guest: {
          guestId: 'guest_123',
          username: 'Artist_1',
          avatar: 'unknown',
        },
      },
    ]) {
      expect(guestSessionResponseSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe('joinRequestResponseSchema', () => {
  it('accepts a valid pending join request response', () => {
    const result = joinRequestResponseSchema.safeParse({
      joinRequest: {
        requestId: 'req_1',
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester: {
          guestId: 'guest_2',
          username: 'Guest_2',
          avatar: 'pencil',
        },
        status: 'PENDING',
        createdAt: '2026-12-03T00:00:00.000Z',
        expiresAt: '2026-12-03T00:00:30.000Z',
      },
    });
    expect(result.success).toBe(true);
  });
});
