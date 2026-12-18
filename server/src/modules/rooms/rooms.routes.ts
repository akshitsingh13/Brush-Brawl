import {
  acceptHostTransferResponseSchema,
  approveJoinRequestResponseSchema,
  chatHistoryResponseSchema,
  chatMessageResponseSchema,
  createReportRequestSchema,
  createReportResponseSchema,
  createRoomRequestSchema,
  currentRoomResponseSchema,
  declineHostTransferResponseSchema,
  hostTransferParamsSchema,
  hostTransferResponseSchema,
  joinRequestParamsSchema,
  joinRequestResponseSchema,
  joinRoomRequestSchema,
  kickPlayerRequestSchema,
  kickPlayerResponseSchema,
  leaveRoomResponseSchema,
  manualRetryParamsSchema,
  manualRetryResponseSchema,
  matchResultParamsSchema,
  matchRecoveryResponseSchema,
  rejectJoinRequestResponseSchema,
  requestHostTransferBodySchema,
  revealedDrawingArtifactParamsSchema,
  revealedDrawingArtifactResponseSchema,
  roomIdParamsSchema,
  roomResponseSchema,
  roundResultParamsSchema,
  roundRevealParamsSchema,
  sendChatMessageRequestSchema,
  setPlayerReadyRequestSchema,
  setRoomJoinOpenRequestSchema,
  SOCKET_EVENTS,
  updateRoomSettingsRequestSchema,
} from '@draw-battle/shared';
import { Router, type Request, type Response } from 'express';
import { getPrismaClient } from '../../database/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import {
  createRequireGuestAuth,
  getAuthenticatedGuest,
} from '../../middleware/requireGuestAuth.js';
import { roomChannel, type TypedSocketServer } from '../../sockets/channels.js';
import {
  defaultEvaluationService,
  type EvaluationPrismaClient,
  type EvaluationService,
  type ManualRetryPrismaClient,
} from '../ai-judge/evaluation.service.js';
import type { DrawingJudge } from '../ai-judge/judge.contract.js';
import type { GuestPrismaClient } from '../guest/guest.service.js';
import {
  defaultMatchProgressionService,
  type MatchProgressionPrismaClient,
  type MatchProgressionService,
} from '../match/matchProgression.service.js';
import {
  defaultMatchRecoveryService,
  type MatchRecoveryPrismaClient,
  type MatchRecoveryService,
} from '../match/matchRecovery.service.js';
import {
  defaultMatchResultService,
  type MatchResultDeps,
  type MatchResultPrismaClient,
  type MatchResultService,
} from '../match/matchResult.service.js';
import {
  defaultMatchRevealService,
  type MatchRevealPrismaClient,
  type MatchRevealService,
} from '../match/matchReveal.service.js';
import type { SubmissionArtifactStore } from '../match/submissionArtifact.store.js';
import {
  createReport,
  type ReportsPrismaClient,
} from '../reports/reports.service.js';
import type { HostTransferStore } from './hostTransfer.store.js';
import type { JoinRequestStore } from './joinRequests.store.js';
import type { LobbyChatStore } from './lobbyChat.store.js';
import type { RoomLifecycleManager } from './roomLifecycle.manager.js';
import {
  acceptHostTransfer,
  approveJoinRequest,
  createRoom,
  declineHostTransfer,
  getCurrentRoom,
  getLobbyChatHistory,
  kickPlayer,
  leaveRoom,
  regenerateRoomCode,
  rejectJoinRequest,
  requestHostTransfer,
  requestJoinRoom,
  sendLobbyChatMessage,
  setPlayerReady,
  setRoomJoinOpen,
  updateRoomSettings,
  type RoomsCreatePrismaClient,
  type RoomsPrismaClient,
} from './rooms.service.js';

export interface RoomsRouterOptions {
  isProduction: boolean;
  prisma?: GuestPrismaClient &
    Partial<RoomsCreatePrismaClient> &
    Partial<RoomsPrismaClient> &
    Partial<ReportsPrismaClient> &
    Partial<MatchRevealPrismaClient> &
    Partial<MatchResultPrismaClient> &
    Partial<MatchProgressionPrismaClient> &
    Partial<MatchRecoveryPrismaClient>;
  joinRequestStore?: JoinRequestStore;
  hostTransferStore?: HostTransferStore;
  lobbyChatStore?: LobbyChatStore;
  lifecycleManager?: RoomLifecycleManager;
  matchRevealService?: MatchRevealService;
  matchResultService?: MatchResultService;
  matchProgressionService?: MatchProgressionService;
  matchRecoveryService?: MatchRecoveryService;
  drawingJudge?: DrawingJudge;
  evaluationService?: EvaluationService;
  onRoundResultApplied?: MatchResultDeps['onRoundResultApplied'];
  submissionArtifactStore?: SubmissionArtifactStore;
  getSocketServer?: () => TypedSocketServer | undefined;
}

/**
 * Mounts authenticated room endpoints under /api/rooms.
 */
export function createRoomsRouter(options: RoomsRouterOptions): Router {
  const router = Router();
  const requireGuestAuth = createRequireGuestAuth({
    isProduction: options.isProduction,
    prisma: options.prisma,
  });
  const roomsCreatePrisma =
    options.prisma && 'room' in options.prisma && options.prisma.room
      ? (options.prisma as RoomsCreatePrismaClient)
      : undefined;
  const roomsPrisma =
    options.prisma &&
    'room' in options.prisma &&
    options.prisma.room &&
    'roomMembership' in options.prisma &&
    options.prisma.roomMembership &&
    '$transaction' in options.prisma &&
    options.prisma.$transaction
      ? (options.prisma as RoomsPrismaClient)
      : undefined;

  router.get(
    '/current',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);

      const room = await getCurrentRoom(guest, {
        prisma: roomsPrisma,
        lifecycleManager: options.lifecycleManager,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(currentRoomResponseSchema.parse({ room }));
    },
  );

  router.post('/', requireGuestAuth, async (req: Request, res: Response) => {
    const guest = getAuthenticatedGuest(req);
    const body = createRoomRequestSchema.parse(req.body ?? {});

    const room = await createRoom(guest, body.settings, {
      prisma: roomsCreatePrisma,
      io: options.getSocketServer?.(),
    });

    res.status(201).json(roomResponseSchema.parse({ room }));
  });

  router.post(
    '/join',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const body = joinRoomRequestSchema.parse(req.body ?? {});

      const joinRequest = await requestJoinRoom(guest, body.code, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        io: options.getSocketServer?.(),
      });

      res.status(201).json(joinRequestResponseSchema.parse({ joinRequest }));
    },
  );

  router.post(
    '/:roomId/join-requests/:requestId/approve',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const params = joinRequestParamsSchema.parse(req.params);

      const result = await approveJoinRequest(guest, params, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        lifecycleManager: options.lifecycleManager,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(approveJoinRequestResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/join-requests/:requestId/reject',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const params = joinRequestParamsSchema.parse(req.params);

      const result = await rejectJoinRequest(guest, params, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(rejectJoinRequestResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/leave',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);

      const result = await leaveRoom(guest, roomId, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        hostTransferStore: options.hostTransferStore,
        lobbyChatStore: options.lobbyChatStore,
        lifecycleManager: options.lifecycleManager,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(leaveRoomResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/kick',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = kickPlayerRequestSchema.parse(req.body ?? {});

      const result = await kickPlayer(guest, roomId, body.guestId, {
        prisma: roomsPrisma,
        hostTransferStore: options.hostTransferStore,
        lifecycleManager: options.lifecycleManager,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(kickPlayerResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/regenerate-code',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);

      const room = await regenerateRoomCode(guest, roomId, {
        prisma: roomsPrisma,
        joinRequestStore: options.joinRequestStore,
        lifecycleManager: options.lifecycleManager,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(roomResponseSchema.parse({ room }));
    },
  );

  router.post(
    '/:roomId/join-open',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = setRoomJoinOpenRequestSchema.parse(req.body ?? {});

      const room = await setRoomJoinOpen(guest, roomId, body.joinOpen, {
        prisma: roomsPrisma,
        lifecycleManager: options.lifecycleManager,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(roomResponseSchema.parse({ room }));
    },
  );

  router.post(
    '/:roomId/host-transfer',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = requestHostTransferBodySchema.parse(req.body ?? {});

      const hostTransfer = await requestHostTransfer(
        guest,
        roomId,
        body.targetGuestId,
        {
          prisma: roomsPrisma,
          hostTransferStore: options.hostTransferStore,
          io: options.getSocketServer?.(),
        },
      );

      res.status(201).json(hostTransferResponseSchema.parse({ hostTransfer }));
    },
  );

  router.post(
    '/:roomId/host-transfer/:transferId/accept',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const params = hostTransferParamsSchema.parse(req.params);

      const result = await acceptHostTransfer(guest, params, {
        prisma: roomsPrisma,
        hostTransferStore: options.hostTransferStore,
        lifecycleManager: options.lifecycleManager,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(acceptHostTransferResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/host-transfer/:transferId/decline',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const params = hostTransferParamsSchema.parse(req.params);

      const result = await declineHostTransfer(guest, params, {
        prisma: roomsPrisma,
        hostTransferStore: options.hostTransferStore,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(declineHostTransferResponseSchema.parse(result));
    },
  );

  router.patch(
    '/:roomId/settings',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = updateRoomSettingsRequestSchema.parse(req.body ?? {});

      const room = await updateRoomSettings(guest, roomId, body.settings, {
        prisma: roomsPrisma,
        lifecycleManager: options.lifecycleManager,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(roomResponseSchema.parse({ room }));
    },
  );

  router.post(
    '/:roomId/ready',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = setPlayerReadyRequestSchema.parse(req.body ?? {});

      const room = await setPlayerReady(guest, roomId, body.isReady, {
        prisma: roomsPrisma,
        lifecycleManager: options.lifecycleManager,
        io: options.getSocketServer?.(),
      });

      res.status(200).json(roomResponseSchema.parse({ room }));
    },
  );

  router.get(
    '/:roomId/chat',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);

      const result = await getLobbyChatHistory(guest, roomId, {
        prisma: roomsPrisma,
        lobbyChatStore: options.lobbyChatStore,
      });

      res.status(200).json(chatHistoryResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/chat',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = sendChatMessageRequestSchema.parse(req.body ?? {});

      const result = await sendLobbyChatMessage(guest, roomId, body.text, {
        prisma: roomsPrisma,
        lobbyChatStore: options.lobbyChatStore,
        io: options.getSocketServer?.(),
      });

      res.status(201).json(chatMessageResponseSchema.parse(result));
    },
  );

  router.post(
    '/:roomId/reports',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const body = createReportRequestSchema.parse(req.body ?? {});

      const result = await createReport(guest, roomId, body, {
        prisma: options.prisma as ReportsPrismaClient | undefined,
        lobbyChatStore: options.lobbyChatStore,
      });

      res.status(201).json(createReportResponseSchema.parse(result));
    },
  );

  const matchRevealService =
    options.matchRevealService ?? defaultMatchRevealService;
  const matchResultService =
    options.matchResultService ?? defaultMatchResultService;
  const matchProgressionService =
    options.matchProgressionService ?? defaultMatchProgressionService;
  const matchRecoveryService =
    options.matchRecoveryService ?? defaultMatchRecoveryService;

  router.get(
    '/:roomId/rounds/:roundId/reveal',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId, roundId } = roundRevealParamsSchema.parse(req.params);
      const reveal = await matchRevealService.getRevealedState(
        guest,
        roomId,
        roundId,
        {
          prisma: options.prisma as MatchRevealPrismaClient | undefined,
        },
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ reveal });
    },
  );

  router.get(
    '/:roomId/rounds/:roundId/submissions/:submissionId/artifact',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId, roundId, submissionId } =
        revealedDrawingArtifactParamsSchema.parse(req.params);
      const artifact = await matchRevealService.getRevealedArtifact(
        guest,
        roomId,
        roundId,
        submissionId,
        {
          prisma: options.prisma as MatchRevealPrismaClient | undefined,
          artifactStore: options.submissionArtifactStore,
        },
      );
      res
        .status(200)
        .json(revealedDrawingArtifactResponseSchema.parse(artifact));
    },
  );

  router.get(
    '/:roomId/rounds/:roundId/result',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId, roundId } = roundResultParamsSchema.parse(req.params);
      const result = await matchResultService.getRoundResult(
        guest,
        roomId,
        roundId,
        {
          prisma: options.prisma as MatchResultPrismaClient | undefined,
        },
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ result });
    },
  );

  router.get(
    '/:roomId/matches/:matchId/result',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId, matchId } = matchResultParamsSchema.parse(req.params);
      const result = await matchProgressionService.getMatchResult(
        guest,
        roomId,
        matchId,
        {
          prisma: options.prisma as MatchProgressionPrismaClient | undefined,
        },
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ result });
    },
  );

  router.get(
    '/:roomId/recovery',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId } = roomIdParamsSchema.parse(req.params);
      const recovery = await matchRecoveryService.getRecoveryState(
        guest,
        roomId,
        {
          prisma: options.prisma as MatchRecoveryPrismaClient | undefined,
          io: options.getSocketServer?.(),
          lifecycleManager: options.lifecycleManager,
          matchRevealService,
          matchResultService: options.matchResultService,
          drawingJudge: options.drawingJudge,
          evaluationService: options.evaluationService,
          onRoundResultApplied: options.onRoundResultApplied,
          artifactStore: options.submissionArtifactStore,
        },
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(matchRecoveryResponseSchema.parse(recovery));
    },
  );

  router.post(
    '/:roomId/rounds/:roundId/submissions/:submissionId/retry',
    requireGuestAuth,
    async (req: Request, res: Response) => {
      const guest = getAuthenticatedGuest(req);
      const { roomId, roundId, submissionId } = manualRetryParamsSchema.parse(
        req.params,
      );
      if (!options.drawingJudge) {
        throw new AppError(
          503,
          'SERVICE_UNAVAILABLE',
          'AI judging is currently unavailable.',
        );
      }

      const evaluationService =
        options.evaluationService ?? defaultEvaluationService;
      const io = options.getSocketServer?.();
      const prisma = (options.prisma ??
        getPrismaClient()) as EvaluationPrismaClient;
      const roundRecord = await prisma.round.findUnique({
        where: { id: roundId },
        select: { matchId: true },
      });
      const resolvedMatchId = roundRecord?.matchId;

      await evaluationService.retrySubmissionManually(
        guest,
        { roomId, roundId, submissionId },
        {
          prisma: options.prisma as ManualRetryPrismaClient | undefined,
          drawingJudge: options.drawingJudge,
          onAttemptClaimed:
            io && resolvedMatchId
              ? async () => {
                  const claimedStatus =
                    await evaluationService.getPublicRoundEvaluationStatus(
                      { roomId, matchId: resolvedMatchId, roundId },
                      {
                        prisma: options.prisma as
                          EvaluationPrismaClient | undefined,
                      },
                    );
                  if (claimedStatus) {
                    io.to(roomChannel(roomId)).emit(
                      SOCKET_EVENTS.EVALUATION_STATUS,
                      claimedStatus,
                    );
                  }
                }
              : undefined,
        },
      );

      let evaluationStatus = null;
      let roundResult = null;
      if (resolvedMatchId) {
        evaluationStatus =
          await evaluationService.getPublicRoundEvaluationStatus(
            { roomId, matchId: resolvedMatchId, roundId },
            { prisma: options.prisma as EvaluationPrismaClient | undefined },
          );
        if (evaluationStatus && io) {
          io.to(roomChannel(roomId)).emit(
            SOCKET_EVENTS.EVALUATION_STATUS,
            evaluationStatus,
          );
        }

        const readyInput = await evaluationService.readRoundResultInputIfReady(
          { roomId, matchId: resolvedMatchId, roundId },
          { prisma: options.prisma as EvaluationPrismaClient | undefined },
        );
        if (readyInput) {
          const applied = await matchResultService.applyEvaluatedResult(
            readyInput,
            {
              prisma: options.prisma as MatchResultPrismaClient | undefined,
              io,
              onRoundResultApplied: options.onRoundResultApplied,
            },
          );
          roundResult = applied.result;
        }
      }

      if (!evaluationStatus) {
        throw new AppError(
          404,
          'NOT_FOUND',
          'Evaluation status not found for this round.',
        );
      }

      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(
        manualRetryResponseSchema.parse({
          evaluationStatus,
          roundResult,
        }),
      );
    },
  );

  return router;
}
