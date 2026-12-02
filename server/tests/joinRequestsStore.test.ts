import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  JOIN_REQUEST_TTL_MS,
  JoinRequestStore,
  REJECTION_COOLDOWN_MS,
} from '../dist/modules/rooms/joinRequests.store.js';

describe('JoinRequestStore', () => {
  let store: JoinRequestStore;
  const requester = {
    guestId: 'guest_2',
    username: 'Guest_2',
    avatar: 'pencil' as const,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    store = new JoinRequestStore();
  });

  afterEach(() => {
    store.clearAll();
    vi.useRealTimers();
  });

  it('creates a pending request and expires it after 30 seconds without triggering cooldown', () => {
    const onExpire = vi.fn();
    const now = 1_700_000_000_000;
    const req = store.createRequest(
      {
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester,
        onExpire,
      },
      now,
    );

    expect(req.status).toBe('PENDING');
    expect(store.getPendingCount()).toBe(1);
    expect(store.getPendingRequest(req.requestId, now + 10_000)).not.toBeNull();

    vi.advanceTimersByTime(JOIN_REQUEST_TTL_MS);

    expect(store.getPendingCount()).toBe(0);
    expect(
      store.getPendingRequest(req.requestId, now + JOIN_REQUEST_TTL_MS),
    ).toBeNull();
    expect(onExpire).toHaveBeenCalledWith({
      requestId: req.requestId,
      roomId: 'room_1',
      requesterGuestId: 'guest_2',
      status: 'EXPIRED',
    });

    // Expired requests must NOT trigger rejection cooldown
    expect(
      store.getCooldownUntil('room_1', 'guest_2', now + JOIN_REQUEST_TTL_MS),
    ).toBeNull();
    const reRequested = store.createRequest(
      {
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester,
      },
      now + JOIN_REQUEST_TTL_MS + 1,
    );
    expect(reRequested.status).toBe('PENDING');
  });

  it('prevents duplicate pending requests for the same room and guest', () => {
    const now = 1_700_000_000_000;
    store.createRequest(
      {
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester,
      },
      now,
    );

    expect(() =>
      store.createRequest(
        {
          roomId: 'room_1',
          roomCode: 'ABCD23',
          requester,
        },
        now + 1_000,
      ),
    ).toThrow('A join request is already pending for this room.');
  });

  it('enforces a two-minute rejection cooldown and allows requests after cooldown expires', () => {
    const now = 1_700_000_000_000;
    const req = store.createRequest(
      {
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester,
      },
      now,
    );

    const rejected = store.rejectRequest(req.requestId, now + 5_000);
    expect(rejected?.resolution.status).toBe('REJECTED');
    expect(store.getPendingCount()).toBe(0);

    // Rejected twice returns null
    expect(store.rejectRequest(req.requestId, now + 5_000)).toBeNull();

    // Within 2-minute cooldown -> blocked
    expect(() =>
      store.createRequest(
        {
          roomId: 'room_1',
          roomCode: 'ABCD23',
          requester,
        },
        now + 5_000 + REJECTION_COOLDOWN_MS - 1_000,
      ),
    ).toThrow('You must wait before requesting to join this room again.');

    // After 2-minute cooldown -> allowed
    const allowed = store.createRequest(
      {
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester,
      },
      now + 5_000 + REJECTION_COOLDOWN_MS,
    );
    expect(allowed.status).toBe('PENDING');
  });

  it('prevents concurrent resolution and clears timers on commit or clearAll', () => {
    const now = 1_700_000_000_000;
    const req = store.createRequest(
      {
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester,
      },
      now,
    );

    const handle = store.beginResolution(req.requestId, now + 1_000);
    expect(handle).not.toBeNull();

    expect(() => store.beginResolution(req.requestId, now + 1_000)).toThrow(
      'This join request is already being processed.',
    );

    handle!.rollback();
    const handle2 = store.beginResolution(req.requestId, now + 1_000);
    expect(handle2).not.toBeNull();
    handle2!.commit();

    expect(store.getPendingCount()).toBe(0);
    expect(store.beginResolution(req.requestId, now + 2_000)).toBeNull();
  });

  it('refuses to cancel an in-progress request and triggers onExpire when rollback crosses expiry', () => {
    const now = 1_700_000_000_000;
    const onExpire = vi.fn();
    const otherRequester = {
      ...requester,
      guestId: 'guest_3',
      username: 'OtherGuest',
    };

    const req1 = store.createRequest(
      {
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester,
        onExpire,
      },
      now,
    );
    const req2 = store.createRequest(
      {
        roomId: 'room_2',
        roomCode: 'EFGH45',
        requester: otherRequester,
      },
      now,
    );

    const handle = store.beginResolution(req1.requestId, now + 1_000);
    expect(handle).not.toBeNull();

    // Cannot cancel while resolution is in progress
    expect(store.cancelRequest(req1.requestId)).toBe(false);
    expect(store.cancelRequestsByRequester(requester.guestId)).toEqual([]);
    expect(store.getPendingCount()).toBe(2);

    // Rolling back after expiry boundary triggers expiry once
    handle!.rollback(now + JOIN_REQUEST_TTL_MS + 500);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onExpire).toHaveBeenCalledWith({
      requestId: req1.requestId,
      roomId: 'room_1',
      requesterGuestId: requester.guestId,
      status: 'EXPIRED',
    });
    expect(store.getPendingCount()).toBe(1);
    expect(store.getPendingRequest(req2.requestId, now + 1_000)).not.toBeNull();
  });

  it('cancels only the disconnected requester pending requests', () => {
    const now = 1_700_000_000_000;
    const onExpireA = vi.fn();
    const onExpireB = vi.fn();
    const requesterB = {
      ...requester,
      guestId: 'guest_3',
      username: 'PlayerThree',
    };

    const reqA = store.createRequest(
      {
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester,
        onExpire: onExpireA,
      },
      now,
    );
    const reqB = store.createRequest(
      {
        roomId: 'room_1',
        roomCode: 'ABCD23',
        requester: requesterB,
        onExpire: onExpireB,
      },
      now,
    );

    expect(store.cancelRequestsByRequester(requester.guestId)).toEqual([
      reqA.requestId,
    ]);
    expect(store.getPendingRequest(reqA.requestId, now + 1_000)).toBeNull();
    expect(store.getPendingRequest(reqB.requestId, now + 1_000)).not.toBeNull();

    vi.advanceTimersByTime(JOIN_REQUEST_TTL_MS + 100);
    expect(onExpireA).not.toHaveBeenCalled();
    expect(onExpireB).toHaveBeenCalledTimes(1);
  });
});
