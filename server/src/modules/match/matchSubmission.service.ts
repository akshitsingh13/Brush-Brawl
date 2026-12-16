import { randomUUID } from 'node:crypto';
import {
  DRAWING_FLUSH_TIMEOUT_MS,
  IN_ROUND_ALLOWED_STATUSES,
  MAX_DRAWING_SNAPSHOT_BYTES,
  roundEndedPayloadSchema,
  roundSubmittedPayloadSchema,
  roundSubmitPayloadSchema,
  SOCKET_EVENTS,
  type DrawingOperation,
  type GuestIdentity,
  type MatchStatus,
  type RoundEndedPayload,
  type RoundSubmittedPayload,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';
import {
  defaultDrawingStreamService,
  type DrawingStreamService,
} from '../drawing/drawingStream.service.js';
import {
  ACTIVE_MEMBERSHIPS_INCLUDE,
  lockRoomForUpdate,
} from '../rooms/room.helpers.js';
import {
  recordSubmission,
  type MatchMachineState,
} from './matchStateMachine.js';
import {
  defaultMatchTimerService,
  type MatchTimerService,
  type RoundExpiredContext,
} from './matchTimer.service.js';
import {
  canonicalizeVisibleOperations,
  defaultSubmissionArtifactStore,
  type SubmissionArtifactStore,
} from './submissionArtifact.store.js';

export const FINALIZATION_WINDOW_MS = DRAWING_FLUSH_TIMEOUT_MS;

const IN_ROUND_STATUS_SET = new Set<string>(IN_ROUND_ALLOWED_STATUSES);

export type MatchSubmissionPrismaClient = Pick<
  PrismaClient,
  'room' | 'match' | 'round' | 'drawingSubmission' | '$transaction'
>;

export interface RoundFinalizedContext {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly roundNumber: number;
  readonly isSuddenDeath: boolean;
  readonly finalizedAt: Date;
}

export interface MatchSubmissionDeps {
  prisma?: MatchSubmissionPrismaClient;
  io?: TypedSocketServer;
  now?: () => Date;
  assertActiveSocket?: () => void;
  drawingStreamService?: DrawingStreamService;
  matchTimerService?: MatchTimerService;
  artifactStore?: SubmissionArtifactStore;
  onRoundFinalized?: (context: RoundFinalizedContext) => void | Promise<void>;
}

export interface SubmitDrawingResult {
  readonly submission: RoundSubmittedPayload;
  readonly alreadySubmitted: boolean;
  readonly roundEnded: RoundEndedPayload | null;
}

interface ActiveFinalizationTimerEntry {
  readonly roomId: string;
  readonly roundId: string;
  readonly token: string;
  readonly deadlineMs: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

function buildActiveRoundMachineState(params: {
  roomId: string;
  match: {
    id: string;
    status: string;
    currentRoundNumber: number;
    playerOneGuestId: string;
    playerTwoGuestId: string;
    playerOneScore: number;
    playerTwoScore: number;
    winnerGuestId: string | null;
  };
  totalRegularRounds: number;
  round: {
    id: string;
    roundNumber: number;
    isSuddenDeath: boolean;
    targetWord: string;
    status: 'PENDING' | 'ACTIVE' | 'ENDED';
  };
  submittedGuestIds: ReadonlySet<string>;
}): MatchMachineState {
  const totalRegularRounds = params.totalRegularRounds === 5 ? 5 : 3;
  return {
    matchId: params.match.id,
    roomId: params.roomId,
    status: params.match.status as MatchStatus,
    totalRegularRounds,
    currentRoundNumber: params.match.currentRoundNumber,
    playerOneGuestId: params.match.playerOneGuestId,
    playerTwoGuestId: params.match.playerTwoGuestId,
    playerOneReady: true,
    playerTwoReady: true,
    playerOneScore: params.match.playerOneScore,
    playerTwoScore: params.match.playerTwoScore,
    winnerGuestId: params.match.winnerGuestId,
    forfeitedByGuestId: null,
    interruptedReason: null,
    activeRound: {
      roundId: params.round.id,
      roundNumber: params.round.roundNumber,
      isSuddenDeath: params.round.isSuddenDeath,
      targetWord: params.round.targetWord,
      status: params.round.status,
      playerOneSubmitted: params.submittedGuestIds.has(
        params.match.playerOneGuestId,
      ),
      playerTwoSubmitted: params.submittedGuestIds.has(
        params.match.playerTwoGuestId,
      ),
      evaluationStatus: 'PENDING',
      resultApplied: false,
    },
  };
}

/**
 * Server-authoritative submission & 5-second post-expiry finalization service.
 * Enforces one submission per player per round, private artifact storage,
 * and atomic transition to EVALUATING once both submissions are secured.
 */
export class MatchSubmissionService {
  private readonly finalizationTimers = new Map<
    string,
    ActiveFinalizationTimerEntry
  >();
  private readonly finalizedRoundIds = new Set<string>();
  private readonly roundIdsByRoom = new Map<string, Set<string>>();
  private isShuttingDown = false;

  private trackRoomRound(roomId: string, roundId: string): void {
    let rounds = this.roundIdsByRoom.get(roomId);
    if (!rounds) {
      rounds = new Set<string>();
      this.roundIdsByRoom.set(roomId, rounds);
    }
    rounds.add(roundId);
  }

  hasActiveFinalizationTimer(roomId: string, roundId?: string): boolean {
    const entry = this.finalizationTimers.get(roomId);
    if (!entry) {
      return false;
    }
    return roundId === undefined || entry.roundId === roundId;
  }

  clearFinalizationTimer(roomId: string, roundId?: string): boolean {
    const existing = this.finalizationTimers.get(roomId);
    if (!existing) {
      return false;
    }
    if (roundId !== undefined && existing.roundId !== roundId) {
      return false;
    }
    clearTimeout(existing.timer);
    this.finalizationTimers.delete(roomId);
    return true;
  }

  clearRoom(roomId: string): boolean {
    const cleared = this.clearFinalizationTimer(roomId);
    const rounds = this.roundIdsByRoom.get(roomId);
    if (rounds) {
      for (const rid of rounds) {
        this.finalizedRoundIds.delete(rid);
      }
      this.roundIdsByRoom.delete(roomId);
    }
    return cleared;
  }

  shutdown(): void {
    this.isShuttingDown = true;
    for (const [roomId, entry] of this.finalizationTimers.entries()) {
      clearTimeout(entry.timer);
      this.finalizationTimers.delete(roomId);
    }
    this.finalizedRoundIds.clear();
    this.roundIdsByRoom.clear();
  }

  /**
   * Handles a player's early submission or post-expiry fallback submission
   * within the authoritative `endsAt + 5_000ms` window.
   */
  async submitDrawing(
    guest: GuestIdentity,
    rawPayload: unknown,
    deps: MatchSubmissionDeps = {},
  ): Promise<SubmitDrawingResult> {
    const parsed = roundSubmitPayloadSchema.parse(rawPayload);
    if (parsed.operations !== undefined) {
      const bytes = Buffer.byteLength(
        JSON.stringify(parsed.operations),
        'utf8',
      );
      if (bytes > MAX_DRAWING_SNAPSHOT_BYTES) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Submitted drawing exceeds maximum allowed size.',
        );
      }
    }

    const prisma = deps.prisma ?? getPrismaClient();
    const drawingStreamService =
      deps.drawingStreamService ?? defaultDrawingStreamService;
    const matchTimerService =
      deps.matchTimerService ?? defaultMatchTimerService;
    const artifactStore = deps.artifactStore ?? defaultSubmissionArtifactStore;
    const now = deps.now ? deps.now() : new Date();

    let finalizedContext: RoundFinalizedContext | null = null;
    const result = await matchTimerService.runWithRoomLock(
      parsed.roomId,
      async () => {
        deps.assertActiveSocket?.();

        const preRoom = await prisma.room.findUnique({
          where: { id: parsed.roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });
        if (!preRoom || preRoom.closedAt !== null) {
          throw new AppError(404, 'NOT_FOUND', 'Room not found.');
        }
        const isMember = preRoom.memberships.some(
          (m) => m.guestId === guest.guestId,
        );
        if (!isMember) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'Only active room members can submit a drawing.',
          );
        }

        const preRound = await prisma.round.findUnique({
          where: { id: parsed.roundId },
          include: {
            match: true,
            submissions: true,
          },
        });
        if (!preRound || preRound.match.roomId !== parsed.roomId) {
          throw new AppError(
            404,
            'NOT_FOUND',
            'Round not found for this room.',
          );
        }

        const isParticipant =
          preRound.match.playerOneGuestId === guest.guestId ||
          preRound.match.playerTwoGuestId === guest.guestId;
        if (!isParticipant) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'Only match participants may submit a drawing.',
          );
        }

        const existingPre = preRound.submissions.find(
          (s) => s.guestId === guest.guestId,
        );
        if (existingPre) {
          drawingStreamService.lockStream(
            parsed.roomId,
            parsed.roundId,
            guest.guestId,
          );
          return {
            submission: roundSubmittedPayloadSchema.parse({
              roomId: parsed.roomId,
              roundId: parsed.roundId,
              guestId: guest.guestId,
              submittedAt: existingPre.submittedAt.toISOString(),
              allSubmitted: preRound.status === 'ENDED',
            }),
            alreadySubmitted: true,
            roundEnded: null,
          };
        }

        if (
          !IN_ROUND_STATUS_SET.has(preRoom.status) ||
          !IN_ROUND_STATUS_SET.has(preRound.match.status) ||
          preRound.status !== 'ACTIVE' ||
          preRound.endedAt !== null
        ) {
          throw new AppError(
            409,
            'CONFLICT',
            'Cannot submit drawing after the round has ended.',
          );
        }

        if (!preRound.endsAt) {
          throw new AppError(
            409,
            'CONFLICT',
            'Round deadline has not been established.',
          );
        }

        const finalizationDeadlineMs =
          preRound.endsAt.getTime() + FINALIZATION_WINDOW_MS;
        if (now.getTime() > finalizationDeadlineMs) {
          throw new AppError(
            409,
            'CONFLICT',
            'Submission deadline has passed.',
          );
        }

        const rawOps: DrawingOperation[] =
          parsed.operations !== undefined
            ? parsed.operations
            : drawingStreamService.getOwnOperations(
                parsed.roomId,
                parsed.roundId,
                guest.guestId,
              );
        const visibleOps = canonicalizeVisibleOperations(rawOps);
        const isBlank = visibleOps.length === 0;

        let uploadedImagePath: string | null = null;
        if (!isBlank) {
          const saved = await artifactStore.saveCanonicalDrawing({
            roomId: parsed.roomId,
            matchId: preRound.matchId,
            roundId: parsed.roundId,
            guestId: guest.guestId,
            operations: visibleOps,
            savedAt: now,
          });
          uploadedImagePath = saved.imagePath;
        }

        let txOutcome:
          | {
              readonly kind: 'already_submitted';
              readonly submission: RoundSubmittedPayload;
            }
          | {
              readonly kind: 'created';
              readonly submission: RoundSubmittedPayload;
              readonly roundEnded: RoundEndedPayload | null;
              readonly matchId: string;
              readonly roundNumber: number;
              readonly isSuddenDeath: boolean;
            };

        try {
          txOutcome = await prisma.$transaction(async (tx) => {
            deps.assertActiveSocket?.();
            await lockRoomForUpdate(tx, parsed.roomId);

            const txRoom = await tx.room.findUnique({
              where: { id: parsed.roomId },
              include: ACTIVE_MEMBERSHIPS_INCLUDE,
            });
            if (!txRoom || txRoom.closedAt !== null) {
              throw new AppError(404, 'NOT_FOUND', 'Room not found.');
            }

            const txRound = await tx.round.findUnique({
              where: { id: parsed.roundId },
              include: {
                match: true,
                submissions: true,
              },
            });
            if (!txRound || txRound.match.roomId !== parsed.roomId) {
              throw new AppError(
                404,
                'NOT_FOUND',
                'Round not found for this room.',
              );
            }

            const existingInTx = txRound.submissions.find(
              (s) => s.guestId === guest.guestId,
            );
            if (existingInTx) {
              return {
                kind: 'already_submitted',
                submission: roundSubmittedPayloadSchema.parse({
                  roomId: parsed.roomId,
                  roundId: parsed.roundId,
                  guestId: guest.guestId,
                  submittedAt: existingInTx.submittedAt.toISOString(),
                  allSubmitted: txRound.status === 'ENDED',
                }),
              };
            }

            if (
              !IN_ROUND_STATUS_SET.has(txRoom.status) ||
              !IN_ROUND_STATUS_SET.has(txRound.match.status) ||
              txRound.status !== 'ACTIVE' ||
              txRound.endedAt !== null
            ) {
              throw new AppError(
                409,
                'CONFLICT',
                'Cannot submit drawing after the round has ended.',
              );
            }

            const submittedGuestIds = new Set(
              txRound.submissions.map((s) => s.guestId),
            );
            const machineState = buildActiveRoundMachineState({
              roomId: parsed.roomId,
              match: txRound.match,
              totalRegularRounds: txRoom.rounds,
              round: txRound,
              submittedGuestIds,
            });
            const nextState = recordSubmission(machineState, {
              guestId: guest.guestId,
            });
            const allSubmitted = nextState.status === 'EVALUATING';

            const created = await tx.drawingSubmission.create({
              data: {
                roundId: txRound.id,
                guestId: guest.guestId,
                imagePath: uploadedImagePath,
                ...(isBlank
                  ? {}
                  : {
                      operationsJson:
                        visibleOps as unknown as Prisma.InputJsonValue,
                    }),
                isBlank,
                submittedAt: now,
              },
            });

            let roundEnded: RoundEndedPayload | null = null;
            if (allSubmitted) {
              await tx.round.update({
                where: { id: txRound.id },
                data: {
                  status: 'ENDED',
                  endedAt: now,
                },
              });
              await tx.match.update({
                where: { id: txRound.matchId },
                data: {
                  status: 'EVALUATING',
                },
              });
              await tx.room.update({
                where: { id: parsed.roomId },
                data: {
                  status: 'EVALUATING',
                  lastActivityAt: now,
                },
              });
              roundEnded = roundEndedPayloadSchema.parse({
                roomId: parsed.roomId,
                matchId: txRound.matchId,
                roundId: txRound.id,
                roundNumber: txRound.roundNumber,
                reason: 'both_submitted',
                endedAt: now.toISOString(),
              });
            }

            return {
              kind: 'created',
              submission: roundSubmittedPayloadSchema.parse({
                roomId: parsed.roomId,
                roundId: parsed.roundId,
                guestId: guest.guestId,
                submittedAt: created.submittedAt.toISOString(),
                allSubmitted,
              }),
              roundEnded,
              matchId: txRound.matchId,
              roundNumber: txRound.roundNumber,
              isSuddenDeath: txRound.isSuddenDeath,
            };
          });
        } catch (error) {
          if (uploadedImagePath !== null) {
            await artifactStore
              .deleteArtifact(uploadedImagePath)
              .catch(() => undefined);
          }
          throw error;
        }

        if (txOutcome.kind === 'already_submitted') {
          drawingStreamService.lockStream(
            parsed.roomId,
            parsed.roundId,
            guest.guestId,
          );
          return {
            submission: txOutcome.submission,
            alreadySubmitted: true,
            roundEnded: null,
          };
        }

        this.trackRoomRound(parsed.roomId, parsed.roundId);
        drawingStreamService.lockStream(
          parsed.roomId,
          parsed.roundId,
          guest.guestId,
        );

        if (txOutcome.submission.allSubmitted) {
          this.finalizedRoundIds.add(parsed.roundId);
          matchTimerService.clearRoundTimer(parsed.roomId, parsed.roundId);
          this.clearFinalizationTimer(parsed.roomId, parsed.roundId);
        }

        if (deps.io) {
          deps.io
            .to(roomChannel(parsed.roomId))
            .emit(SOCKET_EVENTS.ROUND_SUBMITTED, txOutcome.submission);
          if (txOutcome.roundEnded) {
            deps.io
              .to(roomChannel(parsed.roomId))
              .emit(SOCKET_EVENTS.ROUND_ENDED, txOutcome.roundEnded);
          }
        }

        if (txOutcome.submission.allSubmitted) {
          finalizedContext = {
            roomId: parsed.roomId,
            matchId: txOutcome.matchId,
            roundId: parsed.roundId,
            roundNumber: txOutcome.roundNumber,
            isSuddenDeath: txOutcome.isSuddenDeath,
            finalizedAt: now,
          };
        }

        return {
          submission: txOutcome.submission,
          alreadySubmitted: false,
          roundEnded: txOutcome.roundEnded,
        };
      },
    );

    if (finalizedContext) {
      await deps.onRoundFinalized?.(finalizedContext);
    }

    return result;
  }

  /**
   * Starts the 5-second post-expiry finalization window after M4.4's round
   * timer expires. Never extends Round.endsAt.
   */
  startFinalizationWindow(
    context: RoundExpiredContext,
    deps: MatchSubmissionDeps = {},
  ): boolean {
    if (this.isShuttingDown || this.finalizedRoundIds.has(context.roundId)) {
      return false;
    }

    const existing = this.finalizationTimers.get(context.roomId);
    if (existing && existing.roundId === context.roundId) {
      return false;
    }
    if (existing) {
      clearTimeout(existing.timer);
      this.finalizationTimers.delete(context.roomId);
    }

    this.trackRoomRound(context.roomId, context.roundId);
    const now = deps.now ? deps.now() : new Date();
    const deadlineMs = context.endsAt.getTime() + FINALIZATION_WINDOW_MS;
    const delayMs = Math.max(0, deadlineMs - now.getTime());
    const token = randomUUID();

    const timer = setTimeout(() => {
      void this.finalizeExpiredRound(
        context.roomId,
        context.roundId,
        token,
        deps,
      ).catch((error) => {
        console.error(
          `[matchSubmission] error finalizing expired round ${context.roundId} in room ${context.roomId}:`,
          error,
        );
      });
    }, delayMs);
    timer.unref?.();

    this.finalizationTimers.set(context.roomId, {
      roomId: context.roomId,
      roundId: context.roundId,
      token,
      deadlineMs,
      timer,
    });

    return true;
  }

  /**
   * Automatically finalizes any remaining unsubmitted player(s) using the
   * latest valid server-side drawing state when the 5-second window closes.
   */
  async finalizeExpiredRound(
    roomId: string,
    roundId: string,
    token: string,
    deps: MatchSubmissionDeps = {},
  ): Promise<RoundFinalizedContext | null> {
    const prisma = deps.prisma ?? getPrismaClient();
    const drawingStreamService =
      deps.drawingStreamService ?? defaultDrawingStreamService;
    const matchTimerService =
      deps.matchTimerService ?? defaultMatchTimerService;
    const artifactStore = deps.artifactStore ?? defaultSubmissionArtifactStore;
    const now = deps.now ? deps.now() : new Date();

    const finalizedContext = await matchTimerService.runWithRoomLock(
      roomId,
      async () => {
        if (this.isShuttingDown) {
          return null;
        }

        const active = this.finalizationTimers.get(roomId);
        if (!active || active.token !== token || active.roundId !== roundId) {
          return null;
        }

        clearTimeout(active.timer);
        this.finalizationTimers.delete(roomId);

        if (this.finalizedRoundIds.has(roundId)) {
          return null;
        }

        const preRoom = await prisma.room.findUnique({
          where: { id: roomId },
          include: ACTIVE_MEMBERSHIPS_INCLUDE,
        });
        if (
          !preRoom ||
          preRoom.closedAt !== null ||
          !IN_ROUND_STATUS_SET.has(preRoom.status)
        ) {
          return null;
        }

        const preRound = await prisma.round.findUnique({
          where: { id: roundId },
          include: {
            match: true,
            submissions: true,
          },
        });
        if (
          !preRound ||
          preRound.match.roomId !== roomId ||
          !IN_ROUND_STATUS_SET.has(preRound.match.status) ||
          preRound.status !== 'ACTIVE' ||
          preRound.endedAt !== null
        ) {
          return null;
        }

        const participantIds = [
          preRound.match.playerOneGuestId,
          preRound.match.playerTwoGuestId,
        ];
        const existingGuestIds = new Set(
          preRound.submissions.map((s) => s.guestId),
        );
        const preparedArtifacts = new Map<
          string,
          {
            readonly imagePath: string | null;
            readonly isBlank: boolean;
            readonly operationsJson?: Prisma.InputJsonValue;
          }
        >();
        const newlyUploadedPaths: string[] = [];

        for (const guestId of participantIds) {
          if (existingGuestIds.has(guestId)) {
            continue;
          }
          const rawOps = drawingStreamService.getOwnOperations(
            roomId,
            roundId,
            guestId,
          );
          const visibleOps = canonicalizeVisibleOperations(rawOps);
          const isBlank = visibleOps.length === 0;
          let imagePath: string | null = null;
          if (!isBlank) {
            try {
              const saved = await artifactStore.saveCanonicalDrawing({
                roomId,
                matchId: preRound.matchId,
                roundId,
                guestId,
                operations: visibleOps,
                savedAt: now,
              });
              imagePath = saved.imagePath;
              newlyUploadedPaths.push(saved.imagePath);
            } catch {
              // Preserve non-blank unavailable artifact distinction (isBlank: false, imagePath: null)
              imagePath = null;
            }
          }
          preparedArtifacts.set(guestId, {
            imagePath,
            isBlank,
            ...(isBlank || imagePath === null
              ? {}
              : {
                  operationsJson:
                    visibleOps as unknown as Prisma.InputJsonValue,
                }),
          });
        }

        let committed: {
          readonly emissions: RoundSubmittedPayload[];
          readonly matchId: string;
          readonly roundNumber: number;
          readonly isSuddenDeath: boolean;
        } | null;

        try {
          committed = await prisma.$transaction(async (tx) => {
            await lockRoomForUpdate(tx, roomId);

            const txRoom = await tx.room.findUnique({
              where: { id: roomId },
              include: ACTIVE_MEMBERSHIPS_INCLUDE,
            });
            if (
              !txRoom ||
              txRoom.closedAt !== null ||
              !IN_ROUND_STATUS_SET.has(txRoom.status)
            ) {
              return null;
            }

            const txRound = await tx.round.findUnique({
              where: { id: roundId },
              include: {
                match: true,
                submissions: true,
              },
            });
            if (
              !txRound ||
              txRound.match.roomId !== roomId ||
              !IN_ROUND_STATUS_SET.has(txRound.match.status) ||
              txRound.status !== 'ACTIVE' ||
              txRound.endedAt !== null
            ) {
              return null;
            }

            const submittedGuestIds = new Set(
              txRound.submissions.map((s) => s.guestId),
            );
            let machineState = buildActiveRoundMachineState({
              roomId,
              match: txRound.match,
              totalRegularRounds: txRoom.rounds,
              round: txRound,
              submittedGuestIds,
            });

            const missingIds = [
              txRound.match.playerOneGuestId,
              txRound.match.playerTwoGuestId,
            ].filter((id) => !submittedGuestIds.has(id));

            const emissions: RoundSubmittedPayload[] = [];
            for (const guestId of missingIds) {
              const prepared = preparedArtifacts.get(guestId) ?? {
                imagePath: null,
                isBlank: true,
              };
              machineState = recordSubmission(machineState, { guestId });
              const created = await tx.drawingSubmission.create({
                data: {
                  roundId: txRound.id,
                  guestId,
                  imagePath: prepared.imagePath,
                  ...(prepared.operationsJson !== undefined
                    ? { operationsJson: prepared.operationsJson }
                    : {}),
                  isBlank: prepared.isBlank,
                  submittedAt: now,
                },
              });
              emissions.push(
                roundSubmittedPayloadSchema.parse({
                  roomId,
                  roundId: txRound.id,
                  guestId,
                  submittedAt: created.submittedAt.toISOString(),
                  allSubmitted: machineState.status === 'EVALUATING',
                }),
              );
            }

            if (machineState.status === 'EVALUATING') {
              await tx.round.update({
                where: { id: txRound.id },
                data: {
                  status: 'ENDED',
                  endedAt: now,
                },
              });
              await tx.match.update({
                where: { id: txRound.matchId },
                data: {
                  status: 'EVALUATING',
                },
              });
              await tx.room.update({
                where: { id: roomId },
                data: {
                  status: 'EVALUATING',
                  lastActivityAt: now,
                },
              });
            }

            return {
              emissions,
              matchId: txRound.matchId,
              roundNumber: txRound.roundNumber,
              isSuddenDeath: txRound.isSuddenDeath,
            };
          });
        } catch (error) {
          for (const path of newlyUploadedPaths) {
            await artifactStore.deleteArtifact(path).catch(() => undefined);
          }
          throw error;
        }

        if (!committed) {
          for (const path of newlyUploadedPaths) {
            await artifactStore.deleteArtifact(path).catch(() => undefined);
          }
          return null;
        }

        this.finalizedRoundIds.add(roundId);
        matchTimerService.clearRoundTimer(roomId, roundId);
        for (const guestId of participantIds) {
          drawingStreamService.lockStream(roomId, roundId, guestId);
        }

        if (deps.io) {
          for (const emission of committed.emissions) {
            deps.io
              .to(roomChannel(roomId))
              .emit(SOCKET_EVENTS.ROUND_SUBMITTED, emission);
          }
        }

        const finalizedContext: RoundFinalizedContext = {
          roomId,
          matchId: committed.matchId,
          roundId,
          roundNumber: committed.roundNumber,
          isSuddenDeath: committed.isSuddenDeath,
          finalizedAt: now,
        };
        return finalizedContext;
      },
    );

    if (finalizedContext) {
      await deps.onRoundFinalized?.(finalizedContext);
    }

    return finalizedContext;
  }
}

export const defaultMatchSubmissionService = new MatchSubmissionService();
