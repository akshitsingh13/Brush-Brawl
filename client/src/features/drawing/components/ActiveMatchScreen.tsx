import {
  SOCKET_EVENTS,
  type GameCountdownPayload,
  type GameStartedPayload,
  type GuestIdentity,
  type LobbyChatMessage,
  type PresetMessageId,
  type PresetMessagePayload,
  type RoomState,
  type SocketAck,
} from '@draw-battle/shared';
import { useCallback, useEffect, useState } from 'react';
import { leaveRoom, retrySubmissionEvaluation } from '../../../services/api';
import { getErrorMessage } from '../../../utils/errors';
import { formatRemainingSeconds } from '../../room/roomHelpers';
import { useAppPreferences } from '../../preferences/appPreferencesContext';
import type {
  SocketConnectionState,
  TypedClientSocket,
} from '../../room/useRoomSocket';
import type { DrawingEngine } from '../canvas/DrawingEngine';
import { useDrawingSync } from '../hooks/useDrawingSync';
import { useEvaluationStatus } from '../hooks/useEvaluationStatus';
import { useMatchProgression } from '../hooks/useMatchProgression';
import { useMatchRecovery } from '../hooks/useMatchRecovery';
import {
  useMatchReactions,
  useMatchRematch,
  useResultsReturn,
} from '../hooks/useMatchSocial';
import { useRoundResult } from '../hooks/useRoundResult';
import { useRoundReveal } from '../hooks/useRoundReveal';
import type { DrawingSyncSocket } from '../sync/DrawingSyncController';
import { MascotAvatar, StudioButton } from '../../../components/ui';
import { DrawingWorkspace } from './DrawingWorkspace';
import { MatchChatPanel } from './MatchChatPanel';
import { MatchCompletionCard } from './MatchCompletionCard';
import { MatchReactionBar } from './MatchReactionBar';
import { NextRoundCountdown } from './NextRoundCountdown';
import { RoundRevealPanel } from './RoundRevealPanel';

export interface ActiveMatchScreenProps {
  readonly guest: GuestIdentity;
  readonly room: RoomState;
  readonly socket: TypedClientSocket | null;
  readonly connectionState: SocketConnectionState;
  readonly initialActiveRound: GameStartedPayload | null;
  readonly initialCountdown?: GameCountdownPayload | null;
  readonly chatMessages?: LobbyChatMessage[];
  readonly presetMessages?: ReadonlyArray<PresetMessagePayload>;
  readonly isLoadingChat?: boolean;
  readonly onRoomUpdated?: (room: RoomState | null) => void;
}

/**
 * Active match screen integrating M2 DrawingWorkspace, M3 DrawingSync,
 * M4.5 submission/locking, M4.6 reveal, M4.7 results, M4.8 progression,
 * and M4.9 refresh/reconnect recovery on a single shared socket.
 */
export function ActiveMatchScreen({
  guest,
  room,
  socket,
  connectionState,
  initialActiveRound,
  initialCountdown = null,
  chatMessages = [],
  presetMessages = [],
  isLoadingChat = false,
  onRoomUpdated,
}: ActiveMatchScreenProps) {
  const [engine, setEngine] = useState<DrawingEngine | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isLeavingRoom, setIsLeavingRoom] = useState(false);
  const [confirmingLeaveMatch, setConfirmingLeaveMatch] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [retryingSubmissionId, setRetryingSubmissionId] = useState<
    string | null
  >(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const { playSfx } = useAppPreferences();

  const syncSocket = socket as DrawingSyncSocket | null;

  const progression = useMatchProgression({
    socket: syncSocket,
    roomId: room.id,
    matchId: initialActiveRound?.matchId ?? null,
  });

  const activeRound = progression.currentRound ?? initialActiveRound;
  const activeRoundId = activeRound?.roundId ?? null;

  const reveal = useRoundReveal({
    socket: syncSocket,
    roomId: room.id,
    roundId: activeRoundId,
  });

  const evaluationStatus = useEvaluationStatus({
    socket: syncSocket,
    roomId: room.id,
    roundId: activeRoundId,
  });

  const roundResult = useRoundResult({
    socket: syncSocket,
    roomId: room.id,
    roundId: activeRoundId,
  });

  const matchRecovery = useMatchRecovery({
    roomId: room.id,
    currentGuestId: guest.guestId,
  });

  const drawingSync = useDrawingSync({
    socket: syncSocket,
    engine,
    guestId: guest.guestId,
    roomId: room.id,
    roundId: activeRoundId,
  });

  const matchReactions = useMatchReactions({
    socket,
    roomId: room.id,
    isConnected: connectionState === 'connected',
  });

  const matchRematch = useMatchRematch({
    socket,
    roomId: room.id,
    isConnected: connectionState === 'connected',
    recoveredRematch: matchRecovery.recovery?.rematch ?? null,
  });

  const resultsReturn = useResultsReturn({
    socket,
    roomId: room.id,
    isConnected: connectionState === 'connected',
    recoveredReturn: matchRecovery.recovery?.resultsReturn ?? null,
  });

  // Sync live GAME_STARTED events into progression coordinator
  useEffect(() => {
    if (initialActiveRound) {
      progression.coordinator.handleGameStartedEvent(initialActiveRound);
    }
  }, [initialActiveRound, progression.coordinator]);

  // Sync live GAME_COUNTDOWN events into progression coordinator
  useEffect(() => {
    if (initialCountdown) {
      progression.coordinator.handleCountdownEvent(initialCountdown);
    }
  }, [initialCountdown, progression.coordinator]);

  // Reset per-round submission flags when round changes
  useEffect(() => {
    setHasSubmitted(false);
    setSubmitError(null);
    setRetryingSubmissionId(null);
    setRetryError(null);
  }, [activeRoundId]);

  // Keep opponent disconnect presence in sync with ROOM_UPDATED
  const { recover, syncRoomPresence } = matchRecovery;
  useEffect(() => {
    syncRoomPresence(room);
  }, [syncRoomPresence, room]);

  // Restore full match state on initial mount / browser refresh / reconnect
  const { coordinator: progressionCoord } = progression;
  const { coordinator: revealCoord } = reveal;
  const { coordinator: evalStatusCoord } = evaluationStatus;
  const { coordinator: resultCoord } = roundResult;

  useEffect(() => {
    void recover({
      progression: progressionCoord,
      reveal: revealCoord,
      evaluationStatus: evalStatusCoord,
      roundResult: resultCoord,
      onRoundSubmittedRestore: (submitted) => {
        setHasSubmitted(submitted);
      },
    });
  }, [
    recover,
    progressionCoord,
    revealCoord,
    evalStatusCoord,
    resultCoord,
    room.id,
  ]);

  // Play gameplay SFX with dedupe keys so rerenders/duplicate deliveries never replay
  useEffect(() => {
    if (progression.phase === 'countdown' && progression.countdown) {
      void playSfx(
        'countdown',
        `countdown:${progression.countdown.matchId}:${progression.countdown.endsAt}`,
      );
    }
  }, [playSfx, progression.countdown, progression.phase]);

  useEffect(() => {
    if (activeRound?.roundId) {
      void playSfx('round_start', `round_start:${activeRound.roundId}`);
    }
  }, [activeRound?.roundId, playSfx]);

  useEffect(() => {
    if (hasSubmitted && activeRoundId) {
      void playSfx('submission', `submission:${activeRoundId}`);
    }
  }, [activeRoundId, hasSubmitted, playSfx]);

  useEffect(() => {
    if (reveal.status === 'ready' && activeRoundId && !roundResult.result) {
      void playSfx('round_end', `round_end:${activeRoundId}`);
      void playSfx('judging', `judging:${activeRoundId}`);
    }
  }, [activeRoundId, playSfx, reveal.status, roundResult.result]);

  useEffect(() => {
    if (roundResult.result) {
      void playSfx(
        'score_reveal',
        `score_reveal:${roundResult.result.roundId}`,
      );
    }
  }, [playSfx, roundResult.result]);

  useEffect(() => {
    if (progression.matchResult) {
      void playSfx(
        'winner_celebration',
        `winner:${progression.matchResult.matchId}`,
      );
    }
  }, [playSfx, progression.matchResult]);

  // Enforce read-only canvas when restored or submitted, and clear stale submit errors once confirmed
  const {
    markLocked: markDrawingLocked,
    status: drawingSyncStatus,
    submissionConfirmed: drawingSubmissionConfirmed,
  } = drawingSync;

  useEffect(() => {
    if (drawingSubmissionConfirmed) {
      setHasSubmitted(true);
      setSubmitError(null);
    }
  }, [drawingSubmissionConfirmed]);

  useEffect(() => {
    if (hasSubmitted || drawingSyncStatus === 'locked') {
      engine?.setReadOnly(true);
      if (drawingSyncStatus !== 'locked') {
        markDrawingLocked();
      }
    }
  }, [drawingSyncStatus, engine, hasSubmitted, markDrawingLocked]);

  // Tick authoritative timer display against server endsAt
  useEffect(() => {
    const deadlineIso =
      activeRound?.endsAt ??
      progression.countdown?.endsAt ??
      (matchRematch.rematch?.status === 'pending'
        ? matchRematch.rematch.expiresAt
        : null) ??
      (resultsReturn.resultsReturn?.status === 'pending'
        ? resultsReturn.resultsReturn.expiresAt
        : null);
    if (!deadlineIso) {
      return;
    }
    setNowMs(Date.now());
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => clearInterval(interval);
  }, [
    activeRound?.endsAt,
    progression.countdown?.endsAt,
    matchRematch.rematch?.status,
    matchRematch.rematch?.expiresAt,
    resultsReturn.resultsReturn?.status,
    resultsReturn.resultsReturn?.expiresAt,
  ]);

  const handleSubmitDrawing = useCallback(async () => {
    if (
      isSubmitting ||
      hasSubmitted ||
      drawingSync.submissionConfirmed ||
      drawingSync.status === 'locked'
    ) {
      return;
    }
    setSubmitError(null);
    setIsSubmitting(true);
    try {
      await drawingSync.submitDrawing();
      setHasSubmitted(true);
    } catch (error) {
      setSubmitError(getErrorMessage(error, 'Unable to submit drawing.'));
    } finally {
      setIsSubmitting(false);
    }
  }, [drawingSync, hasSubmitted, isSubmitting]);

  const handleRetryEvaluation = useCallback(
    async (submissionId: string) => {
      if (!activeRoundId || retryingSubmissionId) {
        return;
      }
      setRetryError(null);
      setRetryingSubmissionId(submissionId);
      try {
        const response = await retrySubmissionEvaluation(
          room.id,
          activeRoundId,
          submissionId,
        );
        evaluationStatus.coordinator.handleStatusEvent(
          response.evaluationStatus,
        );
        if (response.roundResult) {
          roundResult.coordinator.handleResultEvent(response.roundResult);
        }
      } catch (error) {
        setRetryError(
          getErrorMessage(error, 'Unable to retry judging right now.'),
        );
      } finally {
        setRetryingSubmissionId(null);
      }
    },
    [
      activeRoundId,
      evaluationStatus.coordinator,
      retryingSubmissionId,
      room.id,
      roundResult.coordinator,
    ],
  );

  const handleSendPresetMessage = useCallback(
    async (presetId: PresetMessageId): Promise<void> => {
      if (!socket || connectionState !== 'connected') {
        throw new Error('Not connected to room.');
      }
      await new Promise<void>((resolve, reject) => {
        socket.emit(
          SOCKET_EVENTS.PRESET_SEND,
          { roomId: room.id, presetId },
          (response: SocketAck<PresetMessagePayload>) => {
            if (!response?.ok) {
              reject(
                new Error(
                  response?.error?.message ?? 'Unable to send quick message.',
                ),
              );
              return;
            }
            resolve();
          },
        );
      });
    },
    [connectionState, room.id, socket],
  );

  const handleLeaveCompletedRoom = useCallback(async () => {
    if (isLeavingRoom) {
      return;
    }
    setLeaveError(null);
    setIsLeavingRoom(true);
    try {
      await leaveRoom(room.id);
      onRoomUpdated?.(null);
    } catch (error) {
      setLeaveError(getErrorMessage(error, 'Unable to leave room.'));
    } finally {
      setIsLeavingRoom(false);
    }
  }, [isLeavingRoom, onRoomUpdated, room.id]);

  useEffect(() => {
    if (matchRecovery.recovery?.room) {
      onRoomUpdated?.(matchRecovery.recovery.room);
    }
  }, [matchRecovery.recovery, onRoomUpdated]);

  const effectiveStatus =
    matchRecovery.recovery?.match?.status ??
    matchRecovery.recovery?.room.status ??
    room.status;

  const isLocked = hasSubmitted || drawingSync.status === 'locked';
  const isEvaluatingOrResult =
    effectiveStatus === 'EVALUATING' ||
    effectiveStatus === 'ROUND_RESULT' ||
    reveal.status !== 'idle';
  const isMatchCompleted =
    progression.phase === 'match_completed' ||
    effectiveStatus === 'MATCH_COMPLETED' ||
    effectiveStatus === 'INTERRUPTED';
  const activeBetweenRoundCountdown =
    progression.phase === 'countdown' &&
    progression.countdown &&
    !progression.countdown.cancelled
      ? progression.countdown
      : null;
  const isBetweenRoundCountdown =
    !isMatchCompleted && Boolean(activeBetweenRoundCountdown);

  const remainingRoundSeconds = activeRound
    ? formatRemainingSeconds(activeRound.endsAt, nowMs)
    : 0;
  const selfPlayer =
    room.players.find((player) => player.guestId === guest.guestId) ?? null;
  const opponentPlayer =
    room.players.find((player) => player.guestId !== guest.guestId) ?? null;
  const selfStatusLabel = isLocked ? 'Submitted' : 'Drawing';
  const opponentStatusLabel =
    opponentPlayer?.connectionStatus === 'disconnected' ? 'Offline' : 'Drawing';

  const isDrawingPhase =
    !isMatchCompleted &&
    !activeBetweenRoundCountdown &&
    !isEvaluatingOrResult &&
    (effectiveStatus === 'ROUND_ACTIVE' ||
      effectiveStatus === 'SUDDEN_DEATH') &&
    activeRound !== null;

  const isRevealPhase =
    !isMatchCompleted &&
    !activeBetweenRoundCountdown &&
    isEvaluatingOrResult &&
    reveal.status !== 'idle';

  const matchChatElement = (embedded: boolean, popover = false) => (
    <MatchChatPanel
      roomId={room.id}
      roomStatus={effectiveStatus}
      currentGuestId={guest.guestId}
      players={room.players}
      chatMessages={chatMessages}
      presetMessages={presetMessages}
      isLoadingChat={isLoadingChat}
      isConnected={connectionState === 'connected'}
      onSendPreset={handleSendPresetMessage}
      embedded={embedded}
      popover={popover}
    />
  );

  return (
    <div className="studio-active-match" data-testid="active-match-screen">
      <header className="studio-match-header">
        <div className="studio-match-header__left">
          <span className="studio-match-round-pill">
            {activeRound
              ? activeRound.isSuddenDeath
                ? `Sudden Death · Round ${activeRound.roundNumber}`
                : `Round ${activeRound.roundNumber} of ${activeRound.totalRegularRounds}`
              : effectiveStatus}
          </span>

          <span className="studio-match-player-pill studio-match-player-pill--self">
            <MascotAvatar
              avatar={selfPlayer?.avatar ?? guest.avatar}
              size="sm"
              ring="primary"
              alt=""
            />
            <span>You • {selfStatusLabel}</span>
          </span>

          {opponentPlayer ? (
            <span className="studio-match-player-pill">
              <MascotAvatar avatar={opponentPlayer.avatar} size="sm" alt="" />
              <span>
                {opponentPlayer.username} • {opponentStatusLabel}
              </span>
            </span>
          ) : null}
        </div>

        <h1 className="studio-match-prompt" data-testid="active-round-word">
          {activeRound && !isBetweenRoundCountdown
            ? `Draw: ${activeRound.targetWord}`
            : 'Draw Battle'}
        </h1>

        <div className="studio-match-header__right">
          {activeRound &&
          !isEvaluatingOrResult &&
          !isMatchCompleted &&
          !isBetweenRoundCountdown ? (
            <span
              className="studio-match-timer"
              data-testid="round-timer-display"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="13" r="8" />
                <path d="M12 9v4l2 2" />
                <path d="M5 3 2 6" />
                <path d="m22 6-3-3" />
                <path d="M12 2v3" />
              </svg>
              <span>{remainingRoundSeconds}s</span>
            </span>
          ) : null}

          {!isEvaluatingOrResult &&
          !isMatchCompleted &&
          !isBetweenRoundCountdown ? (
            <StudioButton
              variant="primary"
              size="md"
              disabled={
                isLocked ||
                isSubmitting ||
                !activeRound ||
                connectionState !== 'connected'
              }
              data-testid="submit-drawing-btn"
              onClick={() => void handleSubmitDrawing()}
            >
              {isLocked
                ? 'Submitted'
                : isSubmitting
                  ? 'Submitting…'
                  : 'Submit Drawing'}
            </StudioButton>
          ) : null}

          {!isMatchCompleted ? (
            <StudioButton
              variant="neutral"
              size="sm"
              disabled={isLeavingRoom}
              data-testid="leave-game-btn"
              onClick={() => {
                setLeaveError(null);
                setConfirmingLeaveMatch(true);
              }}
            >
              Leave Game
            </StudioButton>
          ) : null}
        </div>
      </header>

      {confirmingLeaveMatch && !isMatchCompleted ? (
        <div
          role="alertdialog"
          aria-modal="false"
          aria-labelledby="leave-game-confirm-title"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-4"
          data-testid="leave-game-confirm-dialog"
        >
          <div className="flex flex-col gap-1">
            <strong
              id="leave-game-confirm-title"
              className="text-sm font-extrabold text-[var(--db-ink,#242238)]"
            >
              Leave active match?
            </strong>
            <span className="text-xs text-[var(--db-ink-muted,#5A5672)]">
              Leaving an active match counts as a forfeit and awards the win to
              your opponent.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-destructive btn-sm"
              disabled={isLeavingRoom}
              data-testid="confirm-leave-game-btn"
              onClick={() => void handleLeaveCompletedRoom()}
            >
              {isLeavingRoom ? 'Leaving…' : 'Forfeit & Leave'}
            </button>
            <button
              type="button"
              className="btn btn-tertiary btn-sm"
              disabled={isLeavingRoom}
              data-testid="cancel-leave-game-btn"
              onClick={() => setConfirmingLeaveMatch(false)}
            >
              Stay in Match
            </button>
          </div>
        </div>
      ) : null}

      {leaveError && !isMatchCompleted ? (
        <p className="form-alert" role="alert">
          {leaveError}
        </p>
      ) : null}

      {matchRecovery.opponentDisconnected ? (
        <div
          className="banner banner-info"
          role="status"
          data-testid="opponent-disconnected-banner"
        >
          <span>
            Opponent disconnected — they have 30 seconds to reconnect before
            forfeit.
          </span>
        </div>
      ) : null}

      {submitError ? (
        <p className="form-alert" role="alert">
          {submitError}
        </p>
      ) : null}

      {isMatchCompleted ? (
        progression.matchResult ? (
          <div className="flex flex-col gap-4">
            <MatchCompletionCard
              matchResult={progression.matchResult}
              players={room.players}
              currentGuestId={guest.guestId}
              onLeaveRoom={() => void handleLeaveCompletedRoom()}
              isLeavingRoom={isLeavingRoom}
              leaveError={leaveError}
              rematch={matchRematch.rematch}
              onRequestRematch={() => void matchRematch.requestRematch()}
              onAcceptRematch={() => void matchRematch.acceptRematch()}
              onDeclineRematch={() => void matchRematch.declineRematch()}
              isRematchBusy={matchRematch.isBusy}
              rematchError={matchRematch.error}
              resultsReturn={resultsReturn.resultsReturn}
              onReturnToLobby={() => void resultsReturn.requestReturnToLobby()}
              isReturningToLobby={resultsReturn.isBusy}
              returnError={resultsReturn.error}
              isConnected={connectionState === 'connected'}
              nowMs={nowMs}
            />
            <MatchReactionBar
              players={room.players}
              currentGuestId={guest.guestId}
              reactions={matchReactions.reactions}
              isConnected={connectionState === 'connected'}
              isSending={matchReactions.isSending}
              error={matchReactions.error}
              onSendReaction={matchReactions.sendReaction}
            />
          </div>
        ) : (
          <p className="shell-status" data-testid="match-result-loading">
            {matchRecovery.status === 'error'
              ? (matchRecovery.error ?? 'Unable to load match result.')
              : 'Loading match result…'}
          </p>
        )
      ) : activeBetweenRoundCountdown ? (
        <NextRoundCountdown
          countdown={activeBetweenRoundCountdown}
          totalRegularRounds={room.settings.rounds}
          nowMs={nowMs}
          players={room.players}
          currentGuestId={guest.guestId}
        />
      ) : isEvaluatingOrResult ? (
        reveal.status !== 'idle' ? (
          <div className="studio-reveal-view">
            <RoundRevealPanel
              state={reveal}
              players={room.players}
              currentGuestId={guest.guestId}
              roundResult={roundResult.result}
              evaluationStatus={evaluationStatus.status}
              onRetrySubmission={handleRetryEvaluation}
              isRetryingSubmissionId={retryingSubmissionId}
              retryError={retryError}
            />
            <div className="studio-reveal-footer-bar">
              <MatchReactionBar
                players={room.players}
                currentGuestId={guest.guestId}
                reactions={matchReactions.reactions}
                isConnected={connectionState === 'connected'}
                isSending={matchReactions.isSending}
                error={matchReactions.error}
                onSendReaction={matchReactions.sendReaction}
              />
              {matchChatElement(false, true)}
            </div>
          </div>
        ) : (
          <p className="shell-status" data-testid="reveal-pending-status">
            {matchRecovery.status === 'error'
              ? (matchRecovery.error ?? 'Unable to load revealed drawings.')
              : 'Securing drawings and preparing reveal…'}
          </p>
        )
      ) : isDrawingPhase ? (
        <div data-testid="match-drawing-workspace">
          <DrawingWorkspace
            onEngineReady={setEngine}
            rightRailFooter={matchChatElement(true)}
          />
        </div>
      ) : (
        <div className="flex flex-col items-start gap-2">
          <p className="shell-status" data-testid="round-unavailable-status">
            {matchRecovery.status === 'recovering'
              ? 'Recovering active match…'
              : (matchRecovery.error ?? 'Waiting for active round details…')}
          </p>
          {matchRecovery.status === 'error' ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              data-testid="retry-match-recovery-btn"
              onClick={() =>
                void recover({
                  progression: progressionCoord,
                  reveal: revealCoord,
                  evaluationStatus: evalStatusCoord,
                  roundResult: resultCoord,
                  onRoundSubmittedRestore: (submitted) => {
                    setHasSubmitted(submitted);
                  },
                })
              }
            >
              Retry Recovery
            </button>
          ) : null}
        </div>
      )}

      {!isDrawingPhase && !isRevealPhase ? matchChatElement(false) : null}
    </div>
  );
}
