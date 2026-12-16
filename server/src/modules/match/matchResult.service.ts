import {
  roundResultParamsSchema,
  roundResultPayloadSchema,
  SOCKET_EVENTS,
  type GuestIdentity,
  type MatchStatus,
  type RoundResultPayload,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';
import {
  evaluationBreakdownInputSchema,
  evaluationResultInputSchema,
  playerEvaluationScoreInputSchema,
  type EvaluationResultInput,
} from '../ai-judge/judge.contract.js';
import { authorizeRoomMember } from '../rooms/room.authorization.js';
import {
  ACTIVE_MEMBERSHIPS_INCLUDE,
  lockRoomForUpdate,
} from '../rooms/room.helpers.js';
import {
  applyRoundResult,
  type MatchMachineState,
} from './matchStateMachine.js';
import {
  defaultMatchTimerService,
  type MatchTimerService,
} from './matchTimer.service.js';

const POST_RESULT_ALLOWED_MATCH_STATUSES: ReadonlySet<MatchStatus> = new Set([
  'ROUND_RESULT',
  'SUDDEN_DEATH',
  'COUNTDOWN',
  'ROUND_ACTIVE',
  'MATCH_COMPLETED',
]);

export {
  evaluationBreakdownInputSchema,
  evaluationResultInputSchema,
  playerEvaluationScoreInputSchema,
  type EvaluationResultInput,
};

export type MatchResultPrismaClient = Pick<
  PrismaClient,
  | 'room'
  | 'roomMembership'
  | 'match'
  | 'round'
  | 'drawingSubmission'
  | 'evaluation'
  | '$transaction'
>;

export interface RoundResultAppliedContext {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly roundNumber: number;
  readonly isSuddenDeath: boolean;
  readonly result: RoundResultPayload;
  readonly appliedAt: Date;
}

export interface MatchResultDeps {
  prisma?: MatchResultPrismaClient;
  io?: TypedSocketServer;
  now?: () => Date;
  matchTimerService?: MatchTimerService;
  onRoundResultApplied?: (
    context: RoundResultAppliedContext,
  ) => void | Promise<void>;
}

export interface ApplyRoundResultOutcome {
  readonly result: RoundResultPayload;
  readonly alreadyApplied: boolean;
}

function buildEvaluatingMachineState(params: {
  roomId: string;
  totalRegularRounds: number;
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
  round: {
    id: string;
    roundNumber: number;
    isSuddenDeath: boolean;
    targetWord: string;
    status: 'PENDING' | 'ACTIVE' | 'ENDED';
  };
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
      playerOneSubmitted: true,
      playerTwoSubmitted: true,
      evaluationStatus: 'PROCESSING',
      resultApplied: false,
    },
  };
}

/**
 * Persists validated evaluator-independent round scores, updates cumulative
 * match totals atomically, transitions the match to `ROUND_RESULT`, and
 * emits `round:result` exactly once per round.
 */
export class MatchResultService {
  async applyEvaluatedResult(
    rawInput: unknown,
    deps: MatchResultDeps = {},
  ): Promise<ApplyRoundResultOutcome> {
    const parsed = evaluationResultInputSchema.parse(rawInput);
    const prisma = deps.prisma ?? getPrismaClient();
    const matchTimerService =
      deps.matchTimerService ?? defaultMatchTimerService;
    const now = deps.now ? deps.now() : new Date();

    let appliedContext: RoundResultAppliedContext | null = null;

    const outcome = await matchTimerService.runWithRoomLock(
      parsed.roomId,
      async () => {
        const txOutcome = await prisma.$transaction(async (tx) => {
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
              submissions: {
                include: {
                  evaluation: true,
                },
              },
            },
          });
          if (
            !txRound ||
            txRound.matchId !== parsed.matchId ||
            txRound.match.roomId !== parsed.roomId
          ) {
            throw new AppError(
              404,
              'NOT_FOUND',
              'Round not found for this room and match.',
            );
          }

          if (txRound.status !== 'ENDED') {
            throw new AppError(
              409,
              'CONFLICT',
              `Cannot apply round result when round is in state ${txRound.status}.`,
            );
          }

          const p1Sub = txRound.submissions.find(
            (s) => s.guestId === txRound.match.playerOneGuestId,
          );
          const p2Sub = txRound.submissions.find(
            (s) => s.guestId === txRound.match.playerTwoGuestId,
          );
          if (!p1Sub || !p2Sub || txRound.submissions.length !== 2) {
            throw new AppError(
              409,
              'CONFLICT',
              'Cannot apply round result before both submissions exist.',
            );
          }

          const p1Input = parsed.scores.find(
            (s) => s.guestId === p1Sub.guestId && s.submissionId === p1Sub.id,
          );
          const p2Input = parsed.scores.find(
            (s) => s.guestId === p2Sub.guestId && s.submissionId === p2Sub.id,
          );
          if (!p1Input || !p2Input) {
            throw new AppError(
              400,
              'VALIDATION_ERROR',
              'Evaluation scores must match both round submissions and participants.',
            );
          }

          const p1Eval = p1Sub.evaluation;
          const p2Eval = p2Sub.evaluation;
          const isPriorRound =
            txRound.roundNumber < txRound.match.currentRoundNumber;
          const isCurrentRoundPostResult =
            txRound.roundNumber === txRound.match.currentRoundNumber &&
            POST_RESULT_ALLOWED_MATCH_STATUSES.has(
              txRound.match.status as MatchStatus,
            );

          // Durable round-specific idempotency: only treat as already applied
          // when the match has already transitioned past EVALUATING for this round
          // AND both persisted Evaluation rows are SUCCEEDED.
          if (isPriorRound || isCurrentRoundPostResult) {
            if (
              p1Eval?.status === 'SUCCEEDED' &&
              p2Eval?.status === 'SUCCEEDED' &&
              p1Eval.totalScore !== null &&
              p2Eval.totalScore !== null
            ) {
              if (
                p1Eval.totalScore === p1Input.totalScore &&
                p2Eval.totalScore === p2Input.totalScore
              ) {
                const existingPayload = roundResultPayloadSchema.parse({
                  roomId: parsed.roomId,
                  matchId: txRound.matchId,
                  roundId: txRound.id,
                  roundNumber: txRound.roundNumber,
                  isSuddenDeath: txRound.isSuddenDeath,
                  targetWord: txRound.targetWord,
                  nextMatchStatus: txRound.match.status as MatchStatus,
                  evaluatedAt: (p1Eval.evaluatedAt ?? now).toISOString(),
                  results: [
                    {
                      guestId: p1Sub.guestId,
                      roundScore: p1Eval.totalScore,
                      cumulativeScore: txRound.match.playerOneScore,
                      isBlank: p1Sub.isBlank,
                      imageUrl: null,
                    },
                    {
                      guestId: p2Sub.guestId,
                      roundScore: p2Eval.totalScore,
                      cumulativeScore: txRound.match.playerTwoScore,
                      isBlank: p2Sub.isBlank,
                      imageUrl: null,
                    },
                  ],
                });
                return {
                  result: existingPayload,
                  alreadyApplied: true,
                  roundNumber: txRound.roundNumber,
                  isSuddenDeath: txRound.isSuddenDeath,
                };
              }

              throw new AppError(
                409,
                'CONFLICT',
                'Conflicting round result for an already-evaluated round.',
              );
            }

            throw new AppError(
              409,
              'CONFLICT',
              `Cannot apply round result when match is in state ${txRound.match.status}.`,
            );
          }

          if (txRound.roundNumber !== txRound.match.currentRoundNumber) {
            throw new AppError(
              409,
              'CONFLICT',
              'Round does not match the current active match round.',
            );
          }

          if (
            txRoom.status !== 'EVALUATING' ||
            txRound.match.status !== 'EVALUATING'
          ) {
            throw new AppError(
              409,
              'CONFLICT',
              `Cannot apply round result from match state ${txRound.match.status}.`,
            );
          }

          const bothAlreadyEvaluated =
            p1Eval?.status === 'SUCCEEDED' &&
            p2Eval?.status === 'SUCCEEDED' &&
            p1Eval.totalScore !== null &&
            p2Eval.totalScore !== null;

          if (bothAlreadyEvaluated) {
            if (
              p1Eval.totalScore !== p1Input.totalScore ||
              p2Eval.totalScore !== p2Input.totalScore
            ) {
              throw new AppError(
                409,
                'CONFLICT',
                'Conflicting round result for persisted evaluations.',
              );
            }
          } else if (
            p1Eval?.status === 'SUCCEEDED' ||
            p2Eval?.status === 'SUCCEEDED'
          ) {
            throw new AppError(
              409,
              'CONFLICT',
              'Partial evaluation state detected; cannot apply round result.',
            );
          }

          const machineState = buildEvaluatingMachineState({
            roomId: parsed.roomId,
            totalRegularRounds: txRoom.rounds,
            match: txRound.match,
            round: txRound,
          });
          const nextState = applyRoundResult(machineState, {
            playerOneRoundScore: p1Input.totalScore,
            playerTwoRoundScore: p2Input.totalScore,
          });

          if (!bothAlreadyEvaluated) {
            for (const [sub, input] of [
              [p1Sub, p1Input],
              [p2Sub, p2Input],
            ] as const) {
              await tx.evaluation.upsert({
                where: { submissionId: sub.id },
                create: {
                  submissionId: sub.id,
                  modelId: parsed.modelId,
                  rubricVersion: parsed.rubricVersion,
                  status: 'SUCCEEDED',
                  attempts: 1,
                  recognizabilityScore:
                    input.breakdown?.recognizabilityScore ?? null,
                  keyFeaturesScore: input.breakdown?.keyFeaturesScore ?? null,
                  relevanceScore: input.breakdown?.relevanceScore ?? null,
                  completenessScore: input.breakdown?.completenessScore ?? null,
                  totalScore: input.totalScore,
                  errorMessage: null,
                  evaluatedAt: now,
                },
                update: {
                  modelId: parsed.modelId,
                  rubricVersion: parsed.rubricVersion,
                  status: 'SUCCEEDED',
                  totalScore: input.totalScore,
                  recognizabilityScore:
                    input.breakdown?.recognizabilityScore ?? null,
                  keyFeaturesScore: input.breakdown?.keyFeaturesScore ?? null,
                  relevanceScore: input.breakdown?.relevanceScore ?? null,
                  completenessScore: input.breakdown?.completenessScore ?? null,
                  errorMessage: null,
                  evaluatedAt: now,
                },
              });
            }
          }

          await tx.match.update({
            where: { id: txRound.matchId },
            data: {
              status: nextState.status,
              playerOneScore: nextState.playerOneScore,
              playerTwoScore: nextState.playerTwoScore,
            },
          });

          await tx.room.update({
            where: { id: parsed.roomId },
            data: {
              status: nextState.status,
              lastActivityAt: now,
            },
          });

          const payload = roundResultPayloadSchema.parse({
            roomId: parsed.roomId,
            matchId: txRound.matchId,
            roundId: txRound.id,
            roundNumber: txRound.roundNumber,
            isSuddenDeath: txRound.isSuddenDeath,
            targetWord: txRound.targetWord,
            nextMatchStatus: nextState.status,
            evaluatedAt: now.toISOString(),
            results: [
              {
                guestId: p1Sub.guestId,
                roundScore: p1Input.totalScore,
                cumulativeScore: nextState.playerOneScore,
                isBlank: p1Sub.isBlank,
                imageUrl: null,
              },
              {
                guestId: p2Sub.guestId,
                roundScore: p2Input.totalScore,
                cumulativeScore: nextState.playerTwoScore,
                isBlank: p2Sub.isBlank,
                imageUrl: null,
              },
            ],
          });

          return {
            result: payload,
            alreadyApplied: false,
            roundNumber: txRound.roundNumber,
            isSuddenDeath: txRound.isSuddenDeath,
          };
        });

        if (!txOutcome.alreadyApplied && deps.io) {
          deps.io
            .to(roomChannel(parsed.roomId))
            .emit(SOCKET_EVENTS.ROUND_RESULT, txOutcome.result);
        }

        if (!txOutcome.alreadyApplied) {
          appliedContext = {
            roomId: parsed.roomId,
            matchId: parsed.matchId,
            roundId: parsed.roundId,
            roundNumber: txOutcome.roundNumber,
            isSuddenDeath: txOutcome.isSuddenDeath,
            result: txOutcome.result,
            appliedAt: now,
          };
        }

        return {
          result: txOutcome.result,
          alreadyApplied: txOutcome.alreadyApplied,
        };
      },
    );

    if (appliedContext) {
      await deps.onRoundResultApplied?.(appliedContext);
    }

    return outcome;
  }

  /**
   * Restores the persisted round result from PostgreSQL for an authorized
   * room participant on reconnect, or returns null if not yet evaluated.
   */
  async getRoundResult(
    guest: GuestIdentity,
    rawRoomId: string,
    rawRoundId: string,
    deps: Pick<MatchResultDeps, 'prisma'> = {},
  ): Promise<RoundResultPayload | null> {
    const { roomId, roundId } = roundResultParamsSchema.parse({
      roomId: rawRoomId,
      roundId: rawRoundId,
    });
    const prisma = deps.prisma ?? getPrismaClient();

    await authorizeRoomMember(prisma, guest, roomId);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        match: true,
        submissions: {
          include: {
            evaluation: true,
          },
        },
      },
    });
    if (!round || round.match.roomId !== roomId) {
      throw new AppError(404, 'NOT_FOUND', 'Round not found for this room.');
    }

    const isParticipant =
      round.match.playerOneGuestId === guest.guestId ||
      round.match.playerTwoGuestId === guest.guestId;
    if (!isParticipant) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only match participants may access round results.',
      );
    }

    if (
      round.status !== 'ENDED' ||
      !POST_RESULT_ALLOWED_MATCH_STATUSES.has(round.match.status as MatchStatus)
    ) {
      return null;
    }

    const p1Sub = round.submissions.find(
      (s) => s.guestId === round.match.playerOneGuestId,
    );
    const p2Sub = round.submissions.find(
      (s) => s.guestId === round.match.playerTwoGuestId,
    );
    const p1Eval = p1Sub?.evaluation;
    const p2Eval = p2Sub?.evaluation;

    if (
      !p1Sub ||
      !p2Sub ||
      p1Eval?.status !== 'SUCCEEDED' ||
      p2Eval?.status !== 'SUCCEEDED' ||
      p1Eval.totalScore === null ||
      p2Eval.totalScore === null
    ) {
      return null;
    }

    return roundResultPayloadSchema.parse({
      roomId,
      matchId: round.matchId,
      roundId: round.id,
      roundNumber: round.roundNumber,
      isSuddenDeath: round.isSuddenDeath,
      targetWord: round.targetWord,
      nextMatchStatus: round.match.status as MatchStatus,
      evaluatedAt: (
        p1Eval.evaluatedAt ??
        round.endedAt ??
        new Date()
      ).toISOString(),
      results: [
        {
          guestId: p1Sub.guestId,
          roundScore: p1Eval.totalScore,
          cumulativeScore: round.match.playerOneScore,
          isBlank: p1Sub.isBlank,
          imageUrl: null,
        },
        {
          guestId: p2Sub.guestId,
          roundScore: p2Eval.totalScore,
          cumulativeScore: round.match.playerTwoScore,
          isBlank: p2Sub.isBlank,
          imageUrl: null,
        },
      ],
    });
  }
}

export const defaultMatchResultService = new MatchResultService();
