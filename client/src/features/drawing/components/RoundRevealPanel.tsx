import type {
  PlayerRoundScore,
  PlayerState,
  PublicSubmissionEvaluationState,
  RevealedDrawingArtifactResponse,
  RoundEvaluationStatusPayload,
  RoundResultPayload,
} from '@draw-battle/shared';
import { useEffect, useRef, useState } from 'react';
import { getErrorMessage } from '../../../utils/errors';
import { CanvasSurface } from '../canvas/CanvasSurface';
import {
  buildRevealedDrawingFilename,
  composeRevealedDrawingPng,
  copySharePresetMessage,
  shareRevealedDrawing,
  type ShareImageVariant,
} from '../canvas/drawingShare';
import { downloadBlobAsFile } from '../canvas/export';
import { replayDrawingOperations } from '../canvas/replay';
import type { RoundRevealState } from '../hooks/useRoundReveal';

interface RevealedCanvasCardProps {
  readonly playerName: string;
  readonly isSelf: boolean;
  readonly isBlank: boolean;
  readonly artifact: RevealedDrawingArtifactResponse | undefined;
  readonly roundNumber: number;
  readonly isSuddenDeath: boolean;
  readonly targetWord: string;
  readonly isRevealReady: boolean;
  readonly isDemoMode: boolean;
  readonly score?: PlayerRoundScore;
  readonly isRoundLeader?: boolean;
  readonly isRoundTie?: boolean;
}

function RevealedCanvasCard({
  playerName,
  isSelf,
  isBlank,
  artifact,
  roundNumber,
  isSuddenDeath,
  targetWord,
  isRevealReady,
  isDemoMode,
  score,
  isRoundLeader,
  isRoundTie,
}: RevealedCanvasCardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [shareVariant, setShareVariant] =
    useState<ShareImageVariant>('branded');
  const [busyAction, setBusyAction] = useState<'download' | 'share' | null>(
    null,
  );
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const canExport =
    isRevealReady && !isDemoMode && (isBlank || Boolean(artifact));
  const ownerLabel = isSelf ? 'you' : playerName;

  async function handleDownload() {
    if (!canExport || busyAction) {
      return;
    }
    setActionError(null);
    setActionNotice(null);
    setBusyAction('download');
    try {
      const blob = await composeRevealedDrawingPng({
        isRevealReady,
        isDemoMode,
        isBlank,
        artifact,
        variant: 'clean',
        roundNumber,
        isSuddenDeath,
        targetWord,
        ownerLabel,
      });
      const filename = buildRevealedDrawingFilename({
        roundNumber,
        isSuddenDeath,
        ownerLabel,
        variant: 'clean',
      });
      downloadBlobAsFile(blob, filename);
      setActionNotice('PNG downloaded.');
    } catch (error) {
      setActionError(getErrorMessage(error, 'Unable to download PNG.'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleShare() {
    if (!canExport || busyAction) {
      return;
    }
    setActionError(null);
    setActionNotice(null);
    setBusyAction('share');
    try {
      const blob = await composeRevealedDrawingPng({
        isRevealReady,
        isDemoMode,
        isBlank,
        artifact,
        variant: shareVariant,
        roundNumber,
        isSuddenDeath,
        targetWord,
        ownerLabel,
      });
      const filename = buildRevealedDrawingFilename({
        roundNumber,
        isSuddenDeath,
        ownerLabel,
        variant: shareVariant,
      });
      const result = await shareRevealedDrawing({
        blob,
        filename,
        isDemoMode,
      });
      if (result.outcome !== 'cancelled' && result.message) {
        setActionNotice(result.message);
      }
    } catch (error) {
      setActionError(getErrorMessage(error, 'Unable to share drawing.'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCopyLink() {
    if (isDemoMode || busyAction) {
      return;
    }
    setActionError(null);
    const copied = await copySharePresetMessage();
    if (copied) {
      setActionNotice('Share message copied!');
    } else {
      setActionError('Clipboard is unavailable in this browser.');
    }
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || isBlank || !artifact) {
      return;
    }
    const surface = new CanvasSurface();
    const detach = surface.attach(canvas);
    replayDrawingOperations(surface, artifact.operations);
    return () => {
      detach();
    };
  }, [artifact, isBlank]);

  return (
    <article
      className={`flex flex-col gap-3 rounded-2xl border-2 bg-[var(--db-surface,#FFFFFF)] p-4 shadow-[0_4px_0_var(--db-border-strong,#242238)] ${
        isSelf
          ? 'border-[var(--db-accent,#4F46E5)]'
          : 'border-[var(--db-border-strong,#242238)]'
      }`}
      data-testid={isSelf ? 'reveal-card-self' : 'reveal-card-opponent'}
    >
      <header className="flex items-center justify-between gap-2">
        <span className="truncate font-bold text-[var(--db-ink,#242238)]">
          {playerName}
        </span>
        <div className="flex items-center gap-1.5">
          {isRoundLeader ? (
            <span
              className="rounded-full bg-[#DCFCE7] px-2.5 py-0.5 text-xs font-semibold text-[#166534]"
              data-testid="round-leader-badge"
            >
              Round Leader
            </span>
          ) : null}
          {isRoundTie ? (
            <span
              className="rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-xs font-semibold text-[#92400E]"
              data-testid="round-tie-badge"
            >
              Round Tie
            </span>
          ) : null}
          {isSelf ? (
            <span className="rounded-full bg-[var(--db-accent-soft,#EEF2FF)] px-2.5 py-0.5 text-xs font-semibold text-[var(--db-accent,#4F46E5)]">
              You
            </span>
          ) : null}
        </div>
      </header>

      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl border border-[var(--db-border,#E5E7EB)] bg-[#FFFFFF]">
        {isBlank ? (
          <div
            className="flex h-full w-full items-center justify-center text-sm font-medium text-[var(--db-ink-muted,#6B7280)]"
            data-testid="reveal-blank-drawing"
          >
            Blank canvas
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            aria-label={`${playerName}'s drawing (read-only)`}
            className="pointer-events-none block h-full w-full select-none"
          />
        )}
      </div>

      {score ? (
        <div
          className="flex items-center justify-between rounded-xl bg-[var(--db-paper,#FFFDF7)] px-3 py-2 text-sm"
          data-testid="round-score-summary"
        >
          <span className="font-bold text-[var(--db-ink,#242238)]">
            Round: {score.roundScore} / 100
          </span>
          <span className="font-semibold text-[var(--db-ink-muted,#6B7280)]">
            Total: {score.cumulativeScore}
          </span>
        </div>
      ) : null}

      {!isDemoMode && isRevealReady ? (
        <div
          className="flex flex-col gap-2 border-t border-[var(--db-border,#E5E7EB)] pt-2.5"
          data-testid="drawing-export-actions"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!canExport || busyAction !== null}
              data-testid="download-drawing-btn"
              onClick={() => void handleDownload()}
            >
              {busyAction === 'download' ? 'Exporting…' : 'Download PNG'}
            </button>

            <div className="flex flex-wrap items-center gap-1.5">
              <div
                role="group"
                aria-label="Share image style"
                className="inline-flex rounded-lg border border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-0.5 text-xs"
              >
                <button
                  type="button"
                  aria-pressed={shareVariant === 'branded'}
                  className={`rounded-md px-2 py-1 font-semibold ${
                    shareVariant === 'branded'
                      ? 'bg-[var(--db-accent,#4F46E5)] text-white'
                      : 'text-[var(--db-ink,#242238)]'
                  }`}
                  data-testid="share-variant-branded-btn"
                  onClick={() => setShareVariant('branded')}
                >
                  Branded
                </button>
                <button
                  type="button"
                  aria-pressed={shareVariant === 'clean'}
                  className={`rounded-md px-2 py-1 font-semibold ${
                    shareVariant === 'clean'
                      ? 'bg-[var(--db-accent,#4F46E5)] text-white'
                      : 'text-[var(--db-ink,#242238)]'
                  }`}
                  data-testid="share-variant-clean-btn"
                  onClick={() => setShareVariant('clean')}
                >
                  Clean
                </button>
              </div>

              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!canExport || busyAction !== null}
                data-testid="share-drawing-btn"
                onClick={() => void handleShare()}
              >
                {busyAction === 'share' ? 'Sharing…' : 'Share'}
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busyAction !== null}
                data-testid="copy-share-link-btn"
                onClick={() => void handleCopyLink()}
              >
                Copy Link
              </button>
            </div>
          </div>

          {actionNotice ? (
            <p
              className="text-xs font-semibold text-[#166534]"
              role="status"
              data-testid="drawing-action-notice"
            >
              {actionNotice}
            </p>
          ) : null}

          {actionError ? (
            <p
              className="text-xs font-semibold text-[#991B1B]"
              role="alert"
              data-testid="drawing-action-error"
            >
              {actionError}
            </p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export interface RoundRevealPanelProps {
  readonly state: RoundRevealState;
  readonly players: ReadonlyArray<PlayerState>;
  readonly currentGuestId: string;
  readonly roundResult?: RoundResultPayload | null;
  readonly evaluationStatus?: RoundEvaluationStatusPayload | null;
  readonly onRetrySubmission?: (submissionId: string) => void | Promise<void>;
  readonly isRetryingSubmissionId?: string | null;
  readonly retryError?: string | null;
  readonly isDemoMode?: boolean;
}

function getHeaderBadgeText(
  roundResult: RoundResultPayload | null | undefined,
  evaluationStatus: RoundEvaluationStatusPayload | null | undefined,
  isRetrying: boolean,
): string {
  if (roundResult) {
    return 'Round Complete';
  }
  if (isRetrying) {
    return 'Retrying Judging…';
  }
  if (!evaluationStatus) {
    return 'The Art Master is judging';
  }
  switch (evaluationStatus.overallStatus) {
    case 'FAILED':
    case 'PARTIAL_FAILURE':
      return evaluationStatus.providerAvailable
        ? 'Judging Needs Retry'
        : 'Judging Paused';
    case 'SUCCEEDED':
      return 'Finalizing Scores…';
    default:
      return 'The Art Master is judging';
  }
}

function getSelfEvaluationEntry(
  evaluationStatus: RoundEvaluationStatusPayload | null | undefined,
  currentGuestId: string,
): PublicSubmissionEvaluationState | null {
  if (!evaluationStatus) {
    return null;
  }
  return (
    evaluationStatus.submissions.find((s) => s.guestId === currentGuestId) ??
    null
  );
}

/**
 * Simultaneous read-only reveal view for both players' secured drawings,
 * optionally displaying authoritative round and cumulative scores once evaluated.
 */
export function RoundRevealPanel({
  state,
  players,
  currentGuestId,
  roundResult,
  evaluationStatus,
  onRetrySubmission,
  isRetryingSubmissionId,
  retryError,
  isDemoMode = false,
}: RoundRevealPanelProps) {
  const { status, reveal, artifactsBySubmissionId, error } = state;
  if (status === 'idle' || !reveal) {
    return null;
  }

  const playerNameById = new Map(
    players.map((player) => [player.guestId, player.username]),
  );
  const isRetrying = Boolean(isRetryingSubmissionId);
  const selfEvaluation = getSelfEvaluationEntry(
    evaluationStatus,
    currentGuestId,
  );
  const hasFailureState =
    !roundResult &&
    evaluationStatus != null &&
    (evaluationStatus.overallStatus === 'FAILED' ||
      evaluationStatus.overallStatus === 'PARTIAL_FAILURE' ||
      !evaluationStatus.providerAvailable);

  const roundOutcomeText = (() => {
    if (!roundResult || roundResult.results.length < 2) {
      return null;
    }
    const [first, second] = roundResult.results;
    if (!first || !second) {
      return null;
    }
    if (first.roundScore === second.roundScore) {
      return 'Round Tied';
    }
    const leader = first.roundScore > second.roundScore ? first : second;
    if (leader.guestId === currentGuestId) {
      return 'You won this round';
    }
    return `${playerNameById.get(leader.guestId) ?? 'Opponent'} won this round`;
  })();

  return (
    <section
      aria-live="polite"
      className="flex flex-col gap-4 rounded-3xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-5"
      data-testid="round-reveal-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-[var(--db-ink-muted,#6B7280)]">
            {reveal.isSuddenDeath
              ? `Sudden Death · Round ${reveal.roundNumber}`
              : `Round ${reveal.roundNumber}`}{' '}
            · Reveal
          </p>
          <h2 className="text-xl font-extrabold text-[var(--db-ink,#242238)]">
            Word: {reveal.targetWord}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {roundOutcomeText ? (
            <span
              className="rounded-full border border-[var(--db-border-strong,#242238)] bg-[var(--db-accent-soft,#EEF2FF)] px-3 py-1 text-xs font-bold text-[var(--db-accent,#4F46E5)]"
              data-testid="round-result-summary"
            >
              {roundOutcomeText}
            </span>
          ) : null}
          <span
            className="rounded-full border border-[var(--db-border-strong,#242238)] bg-[var(--db-surface,#FFFFFF)] px-3 py-1 text-xs font-semibold text-[var(--db-ink,#242238)]"
            data-testid="reveal-status-badge"
          >
            {getHeaderBadgeText(roundResult, evaluationStatus, isRetrying)}
          </span>
        </div>
      </div>

      {!roundResult && hasFailureState && evaluationStatus ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[#D97706] bg-[#FFFBEB] px-4 py-3 text-sm text-[#92400E]"
          data-testid="evaluation-failure-banner"
        >
          <div className="flex flex-col gap-1">
            <span className="font-bold">
              {evaluationStatus.providerMessage ??
                selfEvaluation?.message ??
                'AI judging is temporarily unavailable. Both drawings are safely preserved.'}
            </span>
            {evaluationStatus.providerRetryAfterAt ? (
              <span className="text-xs font-medium">
                Retry available after{' '}
                {new Date(
                  evaluationStatus.providerRetryAfterAt,
                ).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
                .
              </span>
            ) : !evaluationStatus.providerAvailable ? (
              <span className="text-xs font-medium">
                Provider availability is being checked.
              </span>
            ) : selfEvaluation?.retryExhausted ? (
              <span className="text-xs font-medium">
                Manual retry limit reached for this round.
              </span>
            ) : null}
          </div>

          {selfEvaluation?.status === 'FAILED' &&
          selfEvaluation.manualRetryAvailable &&
          onRetrySubmission ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={isRetrying || !evaluationStatus.providerAvailable}
              data-testid="retry-evaluation-btn"
              onClick={() =>
                void onRetrySubmission(selfEvaluation.submissionId)
              }
            >
              {isRetrying ? 'Retrying…' : 'Retry Judging'}
            </button>
          ) : null}
        </div>
      ) : null}

      {retryError ? (
        <p className="form-alert" role="alert" data-testid="retry-error-alert">
          {retryError}
        </p>
      ) : null}

      {status === 'loading' ? (
        <div
          className="grid grid-cols-1 gap-4 md:grid-cols-2"
          data-testid="reveal-loading"
        >
          {reveal.drawings.map((entry) => (
            <div
              key={entry.submissionId}
              className="aspect-[4/3] animate-pulse rounded-2xl border-2 border-[var(--db-border,#E5E7EB)] bg-[var(--db-surface-muted,#F3F4F6)]"
            />
          ))}
        </div>
      ) : null}

      {status === 'error' ? (
        <div
          role="alert"
          className="rounded-2xl border-2 border-[#DC2626] bg-[#FEF2F2] p-4 text-sm font-medium text-[#991B1B]"
          data-testid="reveal-error"
        >
          {error ?? 'Unable to load revealed drawings. Please retry.'}
        </div>
      ) : null}

      {status === 'ready' ? (
        <div
          className="grid grid-cols-1 gap-4 md:grid-cols-2"
          data-testid="reveal-drawings-grid"
        >
          {reveal.drawings.map((entry) => {
            const playerName =
              playerNameById.get(entry.guestId) ?? entry.guestId;
            const score = roundResult?.results.find(
              (r) => r.guestId === entry.guestId,
            );
            const otherScore = roundResult?.results.find(
              (r) => r.guestId !== entry.guestId,
            );
            const isRoundLeader =
              score !== undefined &&
              otherScore !== undefined &&
              score.roundScore > otherScore.roundScore;
            const isRoundTie =
              score !== undefined &&
              otherScore !== undefined &&
              score.roundScore === otherScore.roundScore;
            return (
              <RevealedCanvasCard
                key={entry.submissionId}
                playerName={playerName}
                isSelf={entry.guestId === currentGuestId}
                isBlank={entry.isBlank}
                artifact={artifactsBySubmissionId[entry.submissionId]}
                roundNumber={reveal.roundNumber}
                isSuddenDeath={reveal.isSuddenDeath}
                targetWord={reveal.targetWord}
                isRevealReady={status === 'ready'}
                isDemoMode={isDemoMode}
                score={score}
                isRoundLeader={isRoundLeader}
                isRoundTie={isRoundTie}
              />
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
