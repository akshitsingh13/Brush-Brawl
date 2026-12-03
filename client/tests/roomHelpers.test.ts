import { describe, expect, it } from 'vitest';
import {
  buildInviteLink,
  extractInviteCode,
  formatRemainingSeconds,
  normalizeRoomCodeInput,
} from '../src/features/room/roomHelpers.js';

describe('roomHelpers', () => {
  it('normalizes room code input to uppercase without whitespace and caps at 6 chars', () => {
    expect(normalizeRoomCodeInput(' ab c2 34xyz ')).toBe('ABC234');
    expect(normalizeRoomCodeInput('k7m')).toBe('K7M');
  });

  it('extracts and normalizes invite code from URL search params', () => {
    expect(extractInviteCode('?code=abc234')).toBe('ABC234');
    expect(extractInviteCode('?foo=1&code=%20xy3456%20')).toBe('XY3456');
    expect(extractInviteCode('')).toBe('');
  });

  it('builds invite links from current origin and room code', () => {
    expect(buildInviteLink('http://localhost:5173', 'abc234')).toBe(
      'http://localhost:5173/?code=ABC234',
    );
  });

  it('computes non-negative remaining seconds until expiry', () => {
    const now = Date.parse('2026-12-03T00:00:00.000Z');
    expect(formatRemainingSeconds('2026-12-03T00:00:30.000Z', now)).toBe(30);
    expect(formatRemainingSeconds('2026-12-03T00:00:00.200Z', now)).toBe(1);
    expect(formatRemainingSeconds('2026-12-02T23:59:55.000Z', now)).toBe(0);
    expect(formatRemainingSeconds('invalid', now)).toBe(0);
  });
});
