import { describe, expect, it } from 'vitest';
import {
  CHAT_MESSAGE_MAX_LENGTH,
  DEFAULT_HISTORY_LIMIT,
  DRAWING_SNAPSHOT_VERSION,
  MAX_DRAWING_BATCH_SIZE,
  MAX_DRAWING_SNAPSHOT_BASE_OPERATIONS,
  MAX_ROUND_SCORE,
  PRESET_REACTIONS,
  SOCKET_EVENTS,
  SOCKET_EVENT_GROUPS,
  chatSendPayloadSchema,
  drawingBatchAckSchema,
  drawingBatchPayloadSchema,
  drawingCommandOperationSchema,
  drawingOperationEventPayloadSchema,
  drawingOperationPayloadSchema,
  drawingSnapshotPayloadSchema,
  drawingSnapshotSchema,
  drawingSyncPayloadSchema,
  drawingSyncResponseSchema,
  gameCountdownPayloadSchema,
  gameStartPayloadSchema,
  gameStartedPayloadSchema,
  matchResultPayloadSchema,
  playerReadyPayloadSchema,
  reactionReceivedPayloadSchema,
  reactionSendPayloadSchema,
  redoDrawingOperationSchema,
  rematchRequestPayloadSchema,
  rematchUpdatedPayloadSchema,
  roomCreatePayloadSchema,
  roomJoinPayloadSchema,
  roundEndedPayloadSchema,
  roundResultPayloadSchema,
  roundSubmitPayloadSchema,
  roundSubmittedPayloadSchema,
  sessionReplacedPayloadSchema,
  undoDrawingOperationSchema,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '../dist/index.js';

const ISO_NOW = '2026-12-04T12:00:00.000Z';

const SAMPLE_OPERATION = {
  type: 'stroke' as const,
  sequence: 0,
  tool: 'brush' as const,
  color: '#242238',
  size: 6,
  opacity: 100,
  points: [
    { x: 0.1, y: 0.2 },
    { x: 0.8, y: 0.9 },
  ],
};

describe('M3.1 shared socket event names and groups', () => {
  it('defines all documented event groups consistently without duplicate event names inside a direction', () => {
    expect(SOCKET_EVENT_GROUPS.room.clientToServer).toEqual([
      SOCKET_EVENTS.ROOM_CREATE,
      SOCKET_EVENTS.ROOM_JOIN,
      SOCKET_EVENTS.ROOM_LEAVE,
    ]);
    expect(SOCKET_EVENT_GROUPS.room.serverToClient).toEqual([
      SOCKET_EVENTS.ROOM_CREATED,
      SOCKET_EVENTS.ROOM_JOINED,
      SOCKET_EVENTS.ROOM_UPDATED,
    ]);
    expect(SOCKET_EVENT_GROUPS.game.clientToServer).toEqual([
      SOCKET_EVENTS.GAME_START,
    ]);
    expect(SOCKET_EVENT_GROUPS.game.serverToClient).toEqual([
      SOCKET_EVENTS.GAME_COUNTDOWN,
      SOCKET_EVENTS.GAME_STARTED,
      SOCKET_EVENTS.ROUND_ENDED,
    ]);
    expect(SOCKET_EVENT_GROUPS.drawing.clientToServer).toEqual([
      SOCKET_EVENTS.DRAWING_OPERATION,
      SOCKET_EVENTS.DRAWING_BATCH,
      SOCKET_EVENTS.DRAWING_SYNC,
    ]);
    expect(SOCKET_EVENT_GROUPS.drawing.serverToClient).toEqual([
      SOCKET_EVENTS.DRAWING_OPERATION,
      SOCKET_EVENTS.DRAWING_SNAPSHOT,
    ]);
    expect(SOCKET_EVENT_GROUPS.submission.clientToServer).toEqual([
      SOCKET_EVENTS.ROUND_SUBMIT,
    ]);
    expect(SOCKET_EVENT_GROUPS.submission.serverToClient).toEqual([
      SOCKET_EVENTS.ROUND_SUBMITTED,
      SOCKET_EVENTS.ROUND_REVEAL,
    ]);
    expect(SOCKET_EVENT_GROUPS.results.clientToServer).toEqual([
      SOCKET_EVENTS.RESULTS_RETURN_LOBBY,
    ]);
    expect(SOCKET_EVENT_GROUPS.results.serverToClient).toEqual([
      SOCKET_EVENTS.EVALUATION_STATUS,
      SOCKET_EVENTS.ROUND_RESULT,
      SOCKET_EVENTS.MATCH_RESULT,
      SOCKET_EVENTS.RESULTS_RETURN_UPDATED,
    ]);
    expect(SOCKET_EVENT_GROUPS.social.clientToServer).toEqual([
      SOCKET_EVENTS.CHAT_SEND,
      SOCKET_EVENTS.PRESET_SEND,
      SOCKET_EVENTS.REACTION_SEND,
    ]);
    expect(SOCKET_EVENT_GROUPS.social.serverToClient).toEqual([
      SOCKET_EVENTS.CHAT_MESSAGE,
      SOCKET_EVENTS.PRESET_MESSAGE,
      SOCKET_EVENTS.REACTION_RECEIVED,
    ]);
    expect(SOCKET_EVENT_GROUPS.rematch.clientToServer).toEqual([
      SOCKET_EVENTS.REMATCH_REQUEST,
    ]);
    expect(SOCKET_EVENT_GROUPS.rematch.serverToClient).toEqual([
      SOCKET_EVENTS.REMATCH_UPDATED,
    ]);
  });

  it('keeps ClientToServerEvents and ServerToClientEvents type-safe against SOCKET_EVENTS', () => {
    const clientKeys: Array<keyof ClientToServerEvents> = [
      SOCKET_EVENTS.ROOM_CREATE,
      SOCKET_EVENTS.ROOM_JOIN,
      SOCKET_EVENTS.ROOM_LEAVE,
      SOCKET_EVENTS.PLAYER_READY,
      SOCKET_EVENTS.GAME_START,
      SOCKET_EVENTS.DRAWING_OPERATION,
      SOCKET_EVENTS.DRAWING_BATCH,
      SOCKET_EVENTS.DRAWING_SYNC,
      SOCKET_EVENTS.ROUND_SUBMIT,
      SOCKET_EVENTS.CHAT_SEND,
      SOCKET_EVENTS.PRESET_SEND,
      SOCKET_EVENTS.REACTION_SEND,
      SOCKET_EVENTS.REMATCH_REQUEST,
    ];
    const serverKeys: Array<keyof ServerToClientEvents> = [
      SOCKET_EVENTS.ROOM_CREATED,
      SOCKET_EVENTS.ROOM_JOINED,
      SOCKET_EVENTS.ROOM_UPDATED,
      SOCKET_EVENTS.PLAYER_UPDATED,
      SOCKET_EVENTS.GAME_COUNTDOWN,
      SOCKET_EVENTS.GAME_STARTED,
      SOCKET_EVENTS.ROUND_ENDED,
      SOCKET_EVENTS.DRAWING_OPERATION,
      SOCKET_EVENTS.DRAWING_SNAPSHOT,
      SOCKET_EVENTS.ROUND_SUBMITTED,
      SOCKET_EVENTS.ROUND_RESULT,
      SOCKET_EVENTS.MATCH_RESULT,
      SOCKET_EVENTS.CHAT_MESSAGE,
      SOCKET_EVENTS.PRESET_MESSAGE,
      SOCKET_EVENTS.REACTION_RECEIVED,
      SOCKET_EVENTS.REMATCH_UPDATED,
      SOCKET_EVENTS.SESSION_REPLACED,
      SOCKET_EVENTS.ERROR,
    ];
    expect(clientKeys).toHaveLength(13);
    expect(serverKeys).toHaveLength(18);
    expect(
      sessionReplacedPayloadSchema.safeParse({ reason: 'duplicate_tab' })
        .success,
    ).toBe(true);
    expect(
      sessionReplacedPayloadSchema.safeParse({ reason: 'other' }).success,
    ).toBe(false);
  });
});

describe('M3.1 socket payload Zod schemas', () => {
  it('accepts valid payloads across room, lobby, game, drawing, submission, results, social, and rematch events', () => {
    expect(roomCreatePayloadSchema.safeParse({}).success).toBe(true);
    expect(roomJoinPayloadSchema.safeParse({ code: 'abcd23' }).success).toBe(
      true,
    );
    expect(playerReadyPayloadSchema.safeParse({ isReady: true }).success).toBe(
      true,
    );
    expect(gameStartPayloadSchema.safeParse({ roomId: 'room_1' }).success).toBe(
      true,
    );
    expect(
      gameCountdownPayloadSchema.safeParse({
        roomId: 'room_1',
        matchId: 'match_1',
        secondsRemaining: 5,
        endsAt: ISO_NOW,
        cancelled: false,
      }).success,
    ).toBe(true);
    expect(
      gameStartedPayloadSchema.safeParse({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        totalRegularRounds: 3,
        isSuddenDeath: false,
        targetWord: 'lighthouse',
        startedAt: ISO_NOW,
        endsAt: ISO_NOW,
      }).success,
    ).toBe(true);
    expect(
      roundEndedPayloadSchema.safeParse({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        reason: 'both_submitted',
        endedAt: ISO_NOW,
      }).success,
    ).toBe(true);
    expect(
      drawingOperationPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        clientOperationId: 'op_1',
        operation: SAMPLE_OPERATION,
      }).success,
    ).toBe(true);
    expect(
      drawingOperationEventPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        operation: SAMPLE_OPERATION,
      }).success,
    ).toBe(true);
    expect(
      drawingSyncPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        lastKnownSequence: -1,
      }).success,
    ).toBe(true);
    expect(
      drawingSnapshotPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        lastSequence: 0,
        operations: [SAMPLE_OPERATION],
      }).success,
    ).toBe(true);
    expect(
      roundSubmitPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        isBlank: false,
        operations: [SAMPLE_OPERATION],
      }).success,
    ).toBe(true);
    expect(
      roundSubmittedPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        submittedAt: ISO_NOW,
        allSubmitted: false,
      }).success,
    ).toBe(true);
    expect(
      roundResultPayloadSchema.safeParse({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        isSuddenDeath: false,
        targetWord: 'lighthouse',
        results: [
          {
            guestId: 'guest_1',
            roundScore: 84,
            cumulativeScore: 84,
            isBlank: false,
            imageUrl: null,
          },
          {
            guestId: 'guest_2',
            roundScore: 72,
            cumulativeScore: 72,
            isBlank: false,
          },
        ],
        nextMatchStatus: 'ROUND_RESULT',
      }).success,
    ).toBe(true);
    expect(
      matchResultPayloadSchema.safeParse({
        roomId: 'room_1',
        matchId: 'match_1',
        status: 'MATCH_COMPLETED',
        winnerGuestId: 'guest_1',
        players: [
          { guestId: 'guest_1', totalScore: 240 },
          { guestId: 'guest_2', totalScore: 210 },
        ],
        completedAt: ISO_NOW,
      }).success,
    ).toBe(true);
    expect(
      chatSendPayloadSchema.safeParse({
        roomId: 'room_1',
        text: 'Good luck!',
      }).success,
    ).toBe(true);
    expect(
      reactionSendPayloadSchema.safeParse({
        roomId: 'room_1',
        emoji: PRESET_REACTIONS[0],
      }).success,
    ).toBe(true);
    expect(
      reactionReceivedPayloadSchema.safeParse({
        roomId: 'room_1',
        fromGuestId: 'guest_1',
        emoji: PRESET_REACTIONS[1],
        sentAt: ISO_NOW,
      }).success,
    ).toBe(true);
    expect(
      rematchRequestPayloadSchema.safeParse({
        roomId: 'room_1',
        action: 'request',
      }).success,
    ).toBe(true);
    expect(
      rematchUpdatedPayloadSchema.safeParse({
        roomId: 'room_1',
        status: 'pending',
        requestedByGuestId: 'guest_1',
        acceptedGuestIds: ['guest_1'],
        expiresAt: ISO_NOW,
      }).success,
    ).toBe(true);
  });

  it('rejects missing required fields, wrong field types, and invalid enums', () => {
    expect(gameStartPayloadSchema.safeParse({}).success).toBe(false);
    expect(gameStartPayloadSchema.safeParse({ roomId: '   ' }).success).toBe(
      false,
    );
    expect(playerReadyPayloadSchema.safeParse({ isReady: 'yes' }).success).toBe(
      false,
    );
    expect(
      roundEndedPayloadSchema.safeParse({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 1,
        reason: 'unknown_reason',
        endedAt: ISO_NOW,
      }).success,
    ).toBe(false);
    expect(
      reactionSendPayloadSchema.safeParse({
        roomId: 'room_1',
        emoji: 'not-an-emoji',
      }).success,
    ).toBe(false);
    expect(
      reactionSendPayloadSchema.safeParse({
        roomId: 'room_1',
        targetGuestId: 'guest_2',
        emoji: PRESET_REACTIONS[0],
      }).success,
    ).toBe(false);
    expect(
      rematchRequestPayloadSchema.safeParse({
        roomId: 'room_1',
        action: 'cancel',
      }).success,
    ).toBe(false);
    expect(
      matchResultPayloadSchema.safeParse({
        roomId: 'room_1',
        matchId: 'match_1',
        status: 'LOBBY',
        winnerGuestId: null,
        players: [{ guestId: 'guest_1', totalScore: 100 }],
        completedAt: ISO_NOW,
      }).success,
    ).toBe(false);
  });

  it('enforces boundary constraints across scores, countdowns, chat length, player counts, and drawing operations', () => {
    expect(
      gameCountdownPayloadSchema.safeParse({
        roomId: 'room_1',
        matchId: 'match_1',
        secondsRemaining: 6,
        endsAt: ISO_NOW,
        cancelled: false,
      }).success,
    ).toBe(false);

    expect(
      roundResultPayloadSchema.safeParse({
        roomId: 'room_1',
        matchId: 'match_1',
        roundId: 'round_1',
        roundNumber: 0,
        isSuddenDeath: false,
        targetWord: 'cat',
        results: [
          {
            guestId: 'guest_1',
            roundScore: MAX_ROUND_SCORE + 1,
            cumulativeScore: 101,
            isBlank: false,
          },
        ],
        nextMatchStatus: 'ROUND_RESULT',
      }).success,
    ).toBe(false);

    expect(
      chatSendPayloadSchema.safeParse({
        roomId: 'room_1',
        text: 'a'.repeat(CHAT_MESSAGE_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);

    expect(
      rematchUpdatedPayloadSchema.safeParse({
        roomId: 'room_1',
        status: 'accepted',
        requestedByGuestId: 'guest_1',
        acceptedGuestIds: ['g1', 'g2', 'g3'],
        expiresAt: null,
      }).success,
    ).toBe(false);

    expect(
      drawingOperationPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        clientOperationId: 'op_bad',
        operation: {
          ...SAMPLE_OPERATION,
          points: [{ x: 1.5, y: 0.5 }],
        },
      }).success,
    ).toBe(false);
    expect(
      sessionReplacedPayloadSchema.safeParse({ reason: 'duplicate_tab' })
        .success,
    ).toBe(true);
    expect(
      sessionReplacedPayloadSchema.safeParse({ reason: 'other' }).success,
    ).toBe(false);
  });
});

describe('M3.6 drawing batch, undo/redo, snapshot, and sync contracts', () => {
  it('validates deterministic undo and redo operation schemas', () => {
    const validUndo = {
      type: 'undo' as const,
      sequence: 1,
      targetClientOperationId: 'op_1',
    };
    const validRedo = {
      type: 'redo' as const,
      sequence: 2,
      targetClientOperationId: 'op_1',
    };

    expect(undoDrawingOperationSchema.safeParse(validUndo).success).toBe(true);
    expect(redoDrawingOperationSchema.safeParse(validRedo).success).toBe(true);
    expect(drawingCommandOperationSchema.safeParse(validUndo).success).toBe(
      true,
    );
    expect(drawingCommandOperationSchema.safeParse(validRedo).success).toBe(
      true,
    );
    expect(
      drawingCommandOperationSchema.safeParse(SAMPLE_OPERATION).success,
    ).toBe(true);

    // Invalid undo/redo cases
    expect(
      undoDrawingOperationSchema.safeParse({
        type: 'undo',
        sequence: 1,
        targetClientOperationId: '   ',
      }).success,
    ).toBe(false);
    expect(
      redoDrawingOperationSchema.safeParse({
        type: 'redo',
        sequence: -1,
        targetClientOperationId: 'op_1',
      }).success,
    ).toBe(false);
    expect(
      undoDrawingOperationSchema.safeParse({
        type: 'undo',
        sequence: 0,
      }).success,
    ).toBe(false);
  });

  it('enforces batch size boundaries (1 and 25 accepted; 0 and 26 rejected) and ack schema', () => {
    const makeItem = (idx: number) => ({
      clientOperationId: `op_${idx}`,
      operation: { ...SAMPLE_OPERATION, sequence: idx },
    });

    expect(
      drawingBatchPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        operations: [makeItem(0)],
      }).success,
    ).toBe(true);

    expect(
      drawingBatchPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        operations: Array.from({ length: MAX_DRAWING_BATCH_SIZE }, (_, i) =>
          makeItem(i),
        ),
      }).success,
    ).toBe(true);

    expect(
      drawingBatchPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        operations: [],
      }).success,
    ).toBe(false);

    expect(
      drawingBatchPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        operations: Array.from({ length: MAX_DRAWING_BATCH_SIZE + 1 }, (_, i) =>
          makeItem(i),
        ),
      }).success,
    ).toBe(false);

    expect(
      drawingBatchAckSchema.safeParse({
        lastAcceptedSequence: 4,
        accepted: [
          { clientOperationId: 'op_0', sequence: 3 },
          { clientOperationId: 'op_1', sequence: 4 },
        ],
      }).success,
    ).toBe(true);

    expect(
      drawingBatchAckSchema.safeParse({
        lastAcceptedSequence: MAX_DRAWING_BATCH_SIZE - 1,
        accepted: Array.from({ length: MAX_DRAWING_BATCH_SIZE }, (_, i) => ({
          clientOperationId: `op_${i}`,
          sequence: i,
        })),
      }).success,
    ).toBe(true);

    expect(
      drawingBatchAckSchema.safeParse({
        lastAcceptedSequence: MAX_DRAWING_BATCH_SIZE,
        accepted: Array.from(
          { length: MAX_DRAWING_BATCH_SIZE + 1 },
          (_, i) => ({
            clientOperationId: `op_${i}`,
            sequence: i,
          }),
        ),
      }).success,
    ).toBe(false);

    expect(
      drawingBatchAckSchema.safeParse({
        lastAcceptedSequence: MAX_DRAWING_BATCH_SIZE - 1,
        accepted: Array.from({ length: MAX_DRAWING_BATCH_SIZE }, (_, i) => ({
          clientOperationId: `op_${i}`,
          sequence: i,
        })),
      }).success,
    ).toBe(true);

    expect(
      drawingBatchAckSchema.safeParse({
        lastAcceptedSequence: MAX_DRAWING_BATCH_SIZE,
        accepted: Array.from(
          { length: MAX_DRAWING_BATCH_SIZE + 1 },
          (_, i) => ({
            clientOperationId: `op_${i}`,
            sequence: i,
          }),
        ),
      }).success,
    ).toBe(false);
  });

  it('validates drawingSnapshotSchema including empty -1 state and history limits', () => {
    const makeStoredEntry = (seq: number) => ({
      clientOperationId: `op_${seq}`,
      sequence: seq,
      operation: { ...SAMPLE_OPERATION, sequence: seq },
    });

    expect(
      drawingSnapshotSchema.safeParse({
        version: DRAWING_SNAPSHOT_VERSION,
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        lastSequence: -1,
        baseOperations: [],
        undoableOperations: [],
        redoOperations: [],
        createdAt: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      drawingSnapshotSchema.safeParse({
        version: DRAWING_SNAPSHOT_VERSION,
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        lastSequence: DEFAULT_HISTORY_LIMIT - 1,
        baseOperations: [makeStoredEntry(0)],
        undoableOperations: Array.from(
          { length: DEFAULT_HISTORY_LIMIT },
          (_, i) => makeStoredEntry(i + 1),
        ),
        redoOperations: Array.from({ length: DEFAULT_HISTORY_LIMIT }, (_, i) =>
          makeStoredEntry(i + 100),
        ),
        createdAt: ISO_NOW,
      }).success,
    ).toBe(true);

    // Wrong version rejected
    expect(
      drawingSnapshotSchema.safeParse({
        version: 2,
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        lastSequence: -1,
        baseOperations: [],
        undoableOperations: [],
        redoOperations: [],
        createdAt: ISO_NOW,
      }).success,
    ).toBe(false);

    // Exceeding DEFAULT_HISTORY_LIMIT in undoableOperations rejected
    expect(
      drawingSnapshotSchema.safeParse({
        version: DRAWING_SNAPSHOT_VERSION,
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        lastSequence: DEFAULT_HISTORY_LIMIT,
        baseOperations: [],
        undoableOperations: Array.from(
          { length: DEFAULT_HISTORY_LIMIT + 1 },
          (_, i) => makeStoredEntry(i),
        ),
        redoOperations: [],
        createdAt: ISO_NOW,
      }).success,
    ).toBe(false);

    // Enforces MAX_DRAWING_SNAPSHOT_BASE_OPERATIONS (1950) bound on baseOperations
    expect(
      drawingSnapshotSchema.safeParse({
        version: DRAWING_SNAPSHOT_VERSION,
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        lastSequence: MAX_DRAWING_SNAPSHOT_BASE_OPERATIONS - 1,
        baseOperations: Array.from(
          { length: MAX_DRAWING_SNAPSHOT_BASE_OPERATIONS },
          (_, i) => makeStoredEntry(i),
        ),
        undoableOperations: [],
        redoOperations: [],
        createdAt: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      drawingSnapshotSchema.safeParse({
        version: DRAWING_SNAPSHOT_VERSION,
        roomId: 'room_1',
        roundId: 'round_1',
        guestId: 'guest_1',
        lastSequence: MAX_DRAWING_SNAPSHOT_BASE_OPERATIONS,
        baseOperations: Array.from(
          { length: MAX_DRAWING_SNAPSHOT_BASE_OPERATIONS + 1 },
          (_, i) => makeStoredEntry(i),
        ),
        undoableOperations: [],
        redoOperations: [],
        createdAt: ISO_NOW,
      }).success,
    ).toBe(false);
  });

  it('validates drawing:sync request and delta/snapshot responses including -1 sequence', () => {
    expect(
      drawingSyncPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        lastKnownSequence: -1,
      }).success,
    ).toBe(true);
    expect(
      drawingSyncPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
        lastKnownSequence: -2,
      }).success,
    ).toBe(false);
    expect(
      drawingSyncPayloadSchema.safeParse({
        roomId: 'room_1',
        roundId: 'round_1',
      }).success,
    ).toBe(false);

    expect(
      drawingSyncResponseSchema.safeParse({
        mode: 'delta',
        roomId: 'room_1',
        roundId: 'round_1',
        lastSequence: 2,
        operations: [
          {
            clientOperationId: 'op_1',
            sequence: 1,
            operation: { ...SAMPLE_OPERATION, sequence: 1 },
          },
          {
            clientOperationId: 'op_2',
            sequence: 2,
            operation: {
              type: 'undo',
              sequence: 2,
              targetClientOperationId: 'op_1',
            },
          },
        ],
      }).success,
    ).toBe(true);

    expect(
      drawingSyncResponseSchema.safeParse({
        mode: 'snapshot',
        roomId: 'room_1',
        roundId: 'round_1',
        snapshot: {
          version: DRAWING_SNAPSHOT_VERSION,
          roomId: 'room_1',
          roundId: 'round_1',
          guestId: 'guest_1',
          lastSequence: -1,
          baseOperations: [],
          undoableOperations: [],
          redoOperations: [],
          createdAt: ISO_NOW,
        },
        subsequentOperations: [],
      }).success,
    ).toBe(true);
    expect(
      sessionReplacedPayloadSchema.safeParse({ reason: 'duplicate_tab' })
        .success,
    ).toBe(true);
    expect(
      sessionReplacedPayloadSchema.safeParse({ reason: 'other' }).success,
    ).toBe(false);
  });
});
