import { createServer } from 'node:http';
import { createApp } from './app.js';
import { loadServerEnv, type EnvConfig } from './config/env.js';
import { disconnectPrisma } from './database/prisma.js';
import { defaultHostTransferStore } from './modules/rooms/hostTransfer.store.js';
import { defaultJoinRequestStore } from './modules/rooms/joinRequests.store.js';
import { defaultLobbyChatStore } from './modules/rooms/lobbyChat.store.js';
import type { DrawingJudge } from './modules/ai-judge/judge.contract.js';
import { createConfiguredDrawingJudge } from './modules/ai-judge/provider.factory.js';
import { defaultEvaluationService } from './modules/ai-judge/evaluation.service.js';
import { defaultDrawingStreamService } from './modules/drawing/drawingStream.service.js';
import {
  defaultMatchCountdownService,
  type CountdownCompletedContext,
} from './modules/match/matchCountdown.service.js';
import { defaultMatchProgressionService } from './modules/match/matchProgression.service.js';
import { defaultMatchRecoveryService } from './modules/match/matchRecovery.service.js';
import { defaultMatchRematchService } from './modules/match/matchRematch.service.js';
import { defaultMatchReturnService } from './modules/match/matchReturn.service.js';
import {
  defaultMatchResultService,
  type RoundResultAppliedContext,
} from './modules/match/matchResult.service.js';
import { defaultMatchRevealService } from './modules/match/matchReveal.service.js';
import { defaultMatchRoundSetupService } from './modules/match/matchRoundSetup.service.js';
import {
  defaultMatchSubmissionService,
  type RoundFinalizedContext,
} from './modules/match/matchSubmission.service.js';
import {
  defaultMatchTimerService,
  type RoundExpiredContext,
} from './modules/match/matchTimer.service.js';
import { defaultSubmissionArtifactStore } from './modules/match/submissionArtifact.store.js';
import { defaultRoomLifecycleManager } from './modules/rooms/roomLifecycle.manager.js';
import { createSocketServer, type TypedSocketServer } from './sockets/index.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

let env: EnvConfig;
let drawingJudge: DrawingJudge | undefined;
try {
  env = loadServerEnv();
  drawingJudge = createConfiguredDrawingJudge(env, {
    artifactStore: defaultSubmissionArtifactStore,
  });
} catch (error) {
  const message =
    error instanceof Error
      ? error.message
      : 'Invalid environment configuration';
  console.error(`[server] ${message}`);
  process.exit(1);
}

const port = env.PORT;
const ioRef: { current?: TypedSocketServer } = {};
const handleRoundResultApplied = (
  appliedContext: RoundResultAppliedContext,
): void => {
  defaultMatchProgressionService.scheduleResultTransition(appliedContext, {
    io: ioRef.current,
    lifecycleManager: defaultRoomLifecycleManager,
    matchTimerService: defaultMatchTimerService,
    matchCountdownService: defaultMatchCountdownService,
    onCountdownCompleted: handleCountdownCompleted,
  });
};

const app = createApp({
  clientOrigin: env.CLIENT_ORIGIN,
  isProduction: env.NODE_ENV === 'production',
  matchRevealService: defaultMatchRevealService,
  matchResultService: defaultMatchResultService,
  matchProgressionService: defaultMatchProgressionService,
  matchRecoveryService: defaultMatchRecoveryService,
  drawingJudge,
  evaluationService: defaultEvaluationService,
  onRoundResultApplied: handleRoundResultApplied,
  submissionArtifactStore: defaultSubmissionArtifactStore,
  getSocketServer: () => ioRef.current,
});
const httpServer = createServer(app);
const handleRoundFinalized = async (
  finalizedContext: RoundFinalizedContext,
): Promise<void> => {
  try {
    await defaultMatchRevealService.revealRound(finalizedContext, {
      io: ioRef.current,
      matchTimerService: defaultMatchTimerService,
      artifactStore: defaultSubmissionArtifactStore,
      drawingJudge,
      matchResultService: defaultMatchResultService,
      onRoundResultApplied: handleRoundResultApplied,
    });
  } catch (error) {
    console.error(
      `[server] failed to reveal round ${finalizedContext.roundId} in room ${finalizedContext.roomId}:`,
      error,
    );
  }
};
const handleRoundExpired = (expiredContext: RoundExpiredContext): void => {
  defaultMatchSubmissionService.startFinalizationWindow(expiredContext, {
    io: ioRef.current,
    drawingStreamService: defaultDrawingStreamService,
    matchTimerService: defaultMatchTimerService,
    artifactStore: defaultSubmissionArtifactStore,
    onRoundFinalized: handleRoundFinalized,
  });
};
const handleCountdownCompleted = async (
  context: CountdownCompletedContext,
): Promise<void> => {
  await defaultMatchRoundSetupService.setupNextRound(context, {
    io: ioRef.current,
    lifecycleManager: defaultRoomLifecycleManager,
    matchTimerService: defaultMatchTimerService,
    onRoundExpired: handleRoundExpired,
  });
};
const io = createSocketServer(httpServer, {
  clientOrigin: env.CLIENT_ORIGIN,
  joinRequestStore: defaultJoinRequestStore,
  hostTransferStore: defaultHostTransferStore,
  lobbyChatStore: defaultLobbyChatStore,
  lifecycleManager: defaultRoomLifecycleManager,
  matchCountdownService: defaultMatchCountdownService,
  matchTimerService: defaultMatchTimerService,
  matchSubmissionService: defaultMatchSubmissionService,
  submissionArtifactStore: defaultSubmissionArtifactStore,
  onRoundFinalized: handleRoundFinalized,
  onCountdownCompleted: handleCountdownCompleted,
});
ioRef.current = io;
defaultRoomLifecycleManager.startInactivitySweep({
  joinRequestStore: defaultJoinRequestStore,
  hostTransferStore: defaultHostTransferStore,
  lobbyChatStore: defaultLobbyChatStore,
  io,
  onRoomClosedCleanup: (roomId) => {
    defaultMatchCountdownService.clearRoom(roomId);
    defaultMatchTimerService.clearRoom(roomId);
    defaultMatchSubmissionService.clearRoom(roomId);
    defaultMatchRevealService.clearRoom(roomId);
    defaultMatchProgressionService.clearRoom(roomId);
    defaultMatchRematchService.clearRoom(roomId);
    defaultMatchReturnService.clearRoom(roomId);
  },
});

let isShuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.info(`[server] received ${signal}, shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[server] graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  io.close(() => {
    const finishShutdown = () => {
      defaultMatchCountdownService.shutdown();
      defaultMatchTimerService.shutdown();
      defaultMatchSubmissionService.shutdown();
      defaultMatchRevealService.shutdown();
      defaultMatchProgressionService.shutdown();
      defaultMatchRematchService.shutdown();
      defaultMatchReturnService.shutdown();
      defaultSubmissionArtifactStore.clearAll();
      defaultRoomLifecycleManager.clearAll();
      defaultJoinRequestStore.clearAll();
      defaultHostTransferStore.clearAll();
      defaultLobbyChatStore.clearAll();
      void disconnectPrisma()
        .catch((err) => {
          console.error('[server] error disconnecting Prisma:', err);
        })
        .finally(() => {
          clearTimeout(forceExitTimer);
          console.info('[server] shutdown complete');
          process.exit(0);
        });
    };

    if (!httpServer.listening) {
      finishShutdown();
      return;
    }

    httpServer.close((err) => {
      if (err) {
        clearTimeout(forceExitTimer);
        console.error('[server] error closing HTTP server:', err);
        process.exit(1);
      }

      finishShutdown();
    });
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

if (!process.env.VERCEL) {
  httpServer.listen(port, () => {
    console.info(`[server] listening on http://localhost:${port}`);
    void defaultMatchRecoveryService
      .recoverActiveMatchesOnStartup({
        io,
        lifecycleManager: defaultRoomLifecycleManager,
        matchCountdownService: defaultMatchCountdownService,
        matchTimerService: defaultMatchTimerService,
        matchSubmissionService: defaultMatchSubmissionService,
        matchRevealService: defaultMatchRevealService,
        matchResultService: defaultMatchResultService,
        matchProgressionService: defaultMatchProgressionService,
        artifactStore: defaultSubmissionArtifactStore,
        drawingJudge,
        evaluationService: defaultEvaluationService,
        onCountdownCompleted: handleCountdownCompleted,
        onRoundExpired: handleRoundExpired,
        onRoundResultApplied: handleRoundResultApplied,
      })
      .catch((err) => {
        console.error(
          '[server] failed to recover active matches on startup:',
          err,
        );
      });
  });
}

export default httpServer;
