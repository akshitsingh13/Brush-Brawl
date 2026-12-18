import {
  SOCKET_EVENTS,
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
import type {
  SocketConnectionState,
  TypedClientSocket,
} from '../../room/useRoomSocket';
import type { DrawingEngine } from '../canvas/DrawingEngine';
import { useDrawingSync } from '../hooks/useDrawingSync';
import { useEvaluationStatus } from '../hooks/useEvaluationStatus';
import { useMatchProgression } from '../hooks/useMatchProgression';
import { useMatchRecovery } from '../hooks/useMatchRecovery';
import { useMatchReactions, useMatchRematch } from '../hooks/useMatchSocial';
import { useRoundResult } from '../hooks/useRoundResult';
import { useRoundReveal } from '../hooks/useRoundReveal';
import type { DrawingSyncSocket } from '../sync/DrawingSyncController';
import { DrawingWorkspace } from './DrawingWorkspace';
import { MatchChatPanel } from './MatchChatPanel';
import { MatchCompletionCard } from './MatchCompletionCard';
import { MatchReactionBar } from './MatchReactionBar';
import { RoundRevealPanel } from './RoundRevealPanel';

export interface ActiveMatchScreenProps {
  readonly guest: GuestIdentity;
  readonly room: RoomState;
  readonly socket: TypedClientSocket | null;
  readonly connectionState: SocketConnectionState;
  readonly initialActiveRound: GameStartedPayload | null;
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
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [retryingSubmissionId, setRetryingSubmissionId] = useState<
    string | null
  >(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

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

  // Sync live GAME_STARTED events into progression coordinator
  useEffect(() => {
    if (initialActiveRound) {
      progression.coordinator.handleGameStartedEvent(initialActiveRound);
    }
  }, [initialActiveRound, progression.coordinator]);

  // Reset per-round submission flags when round changes
  useEffect(() => {
    setHasSubmitted(false);
    setSubmitError(null);
    setRetryingSubmissionId(null);
    setRetryError(null);
  }, [activeRoundId]);

  // Keep opponent disconnect presence in sync with ROOM_UPDATED
  useEffect(() => {
    matchRecovery.syncRoomPresence(room);
  }, [matchRecovery, room]);

  // Restore full match state on initial mount / browser refresh / reconnect
  const { recover } = matchRecovery;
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

  // Enforce read-only canvas when restored or submitted, and clear stale submit errors once confirmed
  useEffect(() => {
    if (drawingSync.submissionConfirmed) {
      setHasSubmitted(true);
      setSubmitError(null);
    }
  }, [drawingSync.submissionConfirmed]);

  useEffect(() => {
    if (hasSubmitted || drawingSync.status === 'locked') {
      engine?.setReadOnly(true);
      drawingSync.markLocked();
    }
  }, [drawingSync, engine, hasSubmitted]);

  // Tick authoritative timer display against server endsAt
  useEffect(() => {
    const deadlineIso =
      activeRound?.endsAt ??
      progression.countdown?.endsAt ??
      (matchRematch.rematch?.status === 'pending'
        ? matchRematch.rematch.expiresAt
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

  const remainingRoundSeconds = activeRound
    ? formatRemainingSeconds(activeRound.endsAt, nowMs)
    : 0;

  return (
    <div className="flex flex-col gap-4" data-testid="active-match-screen">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] px-4 py-3">
        <div className="flex flex-col">
          <span className="text-xs font-bold uppercase tracking-wider text-[var(--db-ink-muted,#6B7280)]">
            {activeRound
              ? activeRound.isSuddenDeath
                ? `Sudden Death · Round ${activeRound.roundNumber}`
                : `Round ${activeRound.roundNumber} of ${activeRound.totalRegularRounds}`
              : effectiveStatus}
          </span>
          <h1
            className="text-xl font-extrabold text-[var(--db-ink,#242238)]"
            data-testid="active-round-word"
          >
            {activeRound ? `Draw: ${activeRound.targetWord}` : 'Draw Battle'}
          </h1>
        </div>

        <div className="flex items-center gap-3">
          {activeRound && !isEvaluatingOrResult && !isMatchCompleted ? (
            <span
              className="rounded-full border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-surface,#FFFFFF)] px-3 py-1 text-sm font-extrabold text-[var(--db-ink,#242238)]"
              data-testid="round-timer-display"
            >
              {remainingRoundSeconds}s
            </span>
          ) : null}

          {!isEvaluatingOrResult && !isMatchCompleted ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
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
            </button>
          ) : null}
        </div>
      </header>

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

      {progression.phase === 'countdown' && progression.countdown ? (
        <div
          className="banner banner-info"
          role="status"
          data-testid="next-round-countdown-banner"
        >
          <span>
            Next round starting in{' '}
            {formatRemainingSeconds(progression.countdown.endsAt, nowMs)}s…
          </span>
        </div>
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
            {reveal.status !== 'idle' ? (
              <RoundRevealPanel
                state={reveal}
                players={room.players}
                currentGuestId={guest.guestId}
                roundResult={roundResult.result}
                evaluationStatus={evaluationStatus.status}
              />
            ) : null}
          </div>
        ) : (
          <p className="shell-status" data-testid="match-result-loading">
            {matchRecovery.status === 'error'
              ? (matchRecovery.error ?? 'Unable to load match result.')
              : 'Loading match result…'}
          </p>
        )
      ) : isEvaluatingOrResult ? (
        reveal.status !== 'idle' ? (
          <div className="flex flex-col gap-4">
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
          <p className="shell-status" data-testid="reveal-pending-status">
            {matchRecovery.status === 'error'
              ? (matchRecovery.error ?? 'Unable to load revealed drawings.')
              : 'Securing drawings and preparing reveal…'}
          </p>
        )
      ) : (effectiveStatus === 'ROUND_ACTIVE' ||
          effectiveStatus === 'SUDDEN_DEATH') &&
        activeRound !== null ? (
        <div data-testid="match-drawing-workspace">
          <DrawingWorkspace onEngineReady={setEngine} />
        </div>
      ) : (
        <p className="shell-status" data-testid="round-unavailable-status">
          {matchRecovery.status === 'recovering'
            ? 'Restoring active round…'
            : (matchRecovery.error ?? 'Waiting for active round details…')}
        </p>
      )}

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
      />
    </div>
  );
}
