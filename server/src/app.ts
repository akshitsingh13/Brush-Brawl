import { healthResponseSchema, type HealthResponse } from '@draw-battle/shared';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { errorHandler } from './middleware/errorHandler.js';
import type { EvaluationService } from './modules/ai-judge/evaluation.service.js';
import type { DrawingJudge } from './modules/ai-judge/judge.contract.js';
import { createGuestRouter } from './modules/guest/guest.routes.js';
import type { GuestPrismaClient } from './modules/guest/guest.service.js';
import type {
  MatchProgressionPrismaClient,
  MatchProgressionService,
} from './modules/match/matchProgression.service.js';
import type {
  MatchRecoveryPrismaClient,
  MatchRecoveryService,
} from './modules/match/matchRecovery.service.js';
import type {
  MatchResultDeps,
  MatchResultPrismaClient,
  MatchResultService,
} from './modules/match/matchResult.service.js';
import type {
  MatchRevealPrismaClient,
  MatchRevealService,
} from './modules/match/matchReveal.service.js';
import type { SubmissionArtifactStore } from './modules/match/submissionArtifact.store.js';
import type { ReportsPrismaClient } from './modules/reports/reports.service.js';
import type { HostTransferStore } from './modules/rooms/hostTransfer.store.js';
import type { JoinRequestStore } from './modules/rooms/joinRequests.store.js';
import type { LobbyChatStore } from './modules/rooms/lobbyChat.store.js';
import type { RoomLifecycleManager } from './modules/rooms/roomLifecycle.manager.js';
import { createRoomsRouter } from './modules/rooms/rooms.routes.js';
import type { RoomsPrismaClient } from './modules/rooms/rooms.service.js';
import type { TypedSocketServer } from './sockets/channels.js';

const DEFAULT_CLIENT_ORIGIN = 'http://localhost:5173';

export interface CreateAppOptions {
  clientOrigin?: string;
  isProduction?: boolean;
  prisma?: GuestPrismaClient &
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
 * Creates and configures the Express application.
 */
export function createApp(options: CreateAppOptions = {}): Express {
  const clientOrigin = options.clientOrigin ?? DEFAULT_CLIENT_ORIGIN;
  const isProduction = options.isProduction ?? false;
  const app = express();
  app.set('etag', false);

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Vary', 'Origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');

    const requestOrigin = req.headers.origin;
    if (requestOrigin === clientOrigin) {
      res.setHeader('Access-Control-Allow-Origin', clientOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      );
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization',
      );
    }

    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }

    next();
  });

  app.use(express.json());

  app.get('/health', (_req: Request, res: Response) => {
    const payload: HealthResponse = healthResponseSchema.parse({
      status: 'ok',
      service: 'draw-battle-server',
      timestamp: new Date().toISOString(),
    });

    res.status(200).json(payload);
  });

  app.use(
    '/api/guest',
    createGuestRouter({
      isProduction,
      prisma: options.prisma,
      getSocketServer: options.getSocketServer,
    }),
  );

  app.use(
    '/api/rooms',
    createRoomsRouter({
      isProduction,
      prisma: options.prisma,
      joinRequestStore: options.joinRequestStore,
      hostTransferStore: options.hostTransferStore,
      lobbyChatStore: options.lobbyChatStore,
      lifecycleManager: options.lifecycleManager,
      matchRevealService: options.matchRevealService,
      matchResultService: options.matchResultService,
      matchProgressionService: options.matchProgressionService,
      matchRecoveryService: options.matchRecoveryService,
      drawingJudge: options.drawingJudge,
      evaluationService: options.evaluationService,
      onRoundResultApplied: options.onRoundResultApplied,
      submissionArtifactStore: options.submissionArtifactStore,
      getSocketServer: options.getSocketServer,
    }),
  );

  app.use(errorHandler);

  return app;
}
