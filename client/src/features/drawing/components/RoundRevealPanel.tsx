import type {
  Avatar,
  PlayerRoundScore,
  PlayerState,
  PublicSubmissionEvaluationState,
  RevealedDrawingArtifactResponse,
  RoundEvaluationStatusPayload,
  RoundResultPayload,
} from '@draw-battle/shared';
import { useEffect, useRef, useState } from 'react';
import { MascotAvatar } from '../../../components/ui';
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
import {
  ART_MASTER_IMAGE_ALT,
  ART_MASTER_IMAGE_SRC,
} from '../roundRevealAssets';

interface RevealedCanvasCardProps {
  readonly playerName: string;
  readonly playerAvatar?: Avatar;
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
  playerAvatar,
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
      className={`studio-reveal-card ${isSelf ? 'studio-reveal-card--self' : ''}`}
      data-testid={isSelf ? 'reveal-card-self' : 'reveal-card-opponent'}
    >
      <header className="studio-reveal-card__head">
        <div className="studio-reveal-card__player">
          {playerAvatar ? (
            <MascotAvatar
              avatar={playerAvatar}
              size="sm"
              ring={isSelf ? 'primary' : undefined}
              alt=""
            />
          ) : null}
          <div className="studio-reveal-card__identity">
            <span className="studio-reveal-card__name">{playerName}</span>
            <span
              className={`studio-reveal-role-pill ${
                isSelf
                  ? 'studio-reveal-role-pill--self'
                  : 'studio-reveal-role-pill--opponent'
              }`}
            >
              {isSelf ? 'You' : 'Opponent'}
            </span>
          </div>
        </div>

        <div className="studio-reveal-card__badges">
          {isRoundLeader ? (
            <span
              className="studio-reveal-badge studio-reveal-badge--leader"
              data-testid="round-leader-badge"
            >
              Round Leader
            </span>
          ) : null}
          {isRoundTie ? (
            <span
              className="studio-reveal-badge studio-reveal-badge--tie"
              data-testid="round-tie-badge"
            >
              Round Tie
            </span>
          ) : null}
          <span className="studio-reveal-badge studio-reveal-badge--submitted">
            Submitted
          </span>
        </div>
      </header>

      <div className="studio-reveal-canvas-frame">
        {isBlank ? (
          <div
            className="studio-reveal-blank"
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
          className="studio-reveal-score-strip"
          data-testid="round-score-summary"
        >
          <span className="studio-reveal-score-strip__round">
            Round: {score.roundScore} / 100
          </span>
          <span className="studio-reveal-score-strip__total">
            Total: {score.cumulativeScore}
          </span>
        </div>
      ) : null}

      {!isDemoMode && isRevealReady ? (
        <div
          className="studio-reveal-actions"
          data-testid="drawing-export-actions"
        >
          <div className="studio-reveal-actions__row">
            <div
              role="group"
              aria-label="Share image style"
              className="studio-reveal-segmented"
            >
              <button
                type="button"
                aria-pressed={shareVariant === 'branded'}
                className={`studio-reveal-segmented__btn ${
                  shareVariant === 'branded' ? 'is-active' : ''
                }`}
                data-testid="share-variant-branded-btn"
                onClick={() => setShareVariant('branded')}
              >
                Branded
              </button>
              <button
                type="button"
                aria-pressed={shareVariant === 'clean'}
                className={`studio-reveal-segmented__btn ${
                  shareVariant === 'clean' ? 'is-active' : ''
                }`}
                data-testid="share-variant-clean-btn"
                onClick={() => setShareVariant('clean')}
              >
                Clean
              </button>
            </div>

            <div className="studio-reveal-actions__btns">
              <button
                type="button"
                className="studio-reveal-action-btn"
                disabled={!canExport || busyAction !== null}
                data-testid="download-drawing-btn"
                onClick={() => void handleDownload()}
              >
                {busyAction === 'download' ? 'Exporting…' : 'Download PNG'}
              </button>

              <button
                type="button"
                className="studio-reveal-action-btn studio-reveal-action-btn--primary"
                disabled={!canExport || busyAction !== null}
                data-testid="share-drawing-btn"
                onClick={() => void handleShare()}
              >
                {busyAction === 'share' ? 'Sharing…' : 'Share'}
              </button>

              <button
                type="button"
                className="studio-reveal-action-btn"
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
              className="studio-reveal-feedback studio-reveal-feedback--ok"
              role="status"
              data-testid="drawing-action-notice"
            >
              {actionNotice}
            </p>
          ) : null}

          {actionError ? (
            <p
              className="studio-reveal-feedback studio-reveal-feedback--err"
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
 * Simultaneous read-only reveal view styled after Concept B — Creative Studio,
 * displaying both canonical drawings, export/share actions, and The Art Master's
 * Verdict bound strictly to real runtime round and evaluation state.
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

  const playerById = new Map(players.map((player) => [player.guestId, player]));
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
    const leaderName = playerById.get(leader.guestId)?.username ?? 'Opponent';
    return `${leaderName} won this round`;
  })();

  const orderedDrawings = [...reveal.drawings].sort((a, b) => {
    if (a.guestId === currentGuestId) return -1;
    if (b.guestId === currentGuestId) return 1;
    return 0;
  });

  const firstDrawing = orderedDrawings[0];
  const secondDrawing = orderedDrawings[1];

  const renderCanvasCard = (entry: (typeof reveal.drawings)[number]) => {
    const player = playerById.get(entry.guestId);
    const playerName = player?.username ?? entry.guestId;
    const score = roundResult?.results.find((r) => r.guestId === entry.guestId);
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
        playerAvatar={player?.avatar}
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
  };

  const renderPlayerVerdictCard = (guestId: string, isSelf: boolean) => {
    const player = playerById.get(guestId);
    const playerName = player?.username ?? guestId;
    const score = roundResult?.results.find((r) => r.guestId === guestId);
    const otherScore = roundResult?.results.find((r) => r.guestId !== guestId);
    if (!score) {
      return null;
    }
    const isWinner =
      otherScore !== undefined && score.roundScore > otherScore.roundScore;
    const isTie =
      otherScore !== undefined && score.roundScore === otherScore.roundScore;

    return (
      <div
        key={guestId}
        className={`studio-verdict-player ${
          isSelf
            ? 'studio-verdict-player--self'
            : 'studio-verdict-player--opponent'
        }`}
      >
        <div className="studio-verdict-player__head">
          <div className="studio-verdict-player__identity">
            {player?.avatar ? (
              <MascotAvatar avatar={player.avatar} size="sm" alt="" />
            ) : null}
            <div>
              <span className="studio-verdict-player__name">{playerName}</span>
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                <span
                  className={`studio-verdict-player__tag ${
                    isWinner ? 'is-winner' : isTie ? 'is-tie' : 'is-runner'
                  }`}
                >
                  {isWinner ? 'Winner' : isTie ? 'Tied' : '2nd Place'}
                </span>
                <span className="studio-verdict-player__cumulative">
                  Total: {score.cumulativeScore}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="studio-verdict-player__score">
          <span className="studio-verdict-player__num">{score.roundScore}</span>
          <span className="studio-verdict-player__max">/ 100</span>
        </div>
      </div>
    );
  };

  return (
    <section
      aria-live="polite"
      className="studio-reveal-shell"
      data-testid="round-reveal-panel"
    >
      {/* Top Reveal Banner */}
      <div className="studio-reveal-topbar">
        <div className="studio-reveal-topbar__meta">
          <span className="studio-reveal-round-pill">
            {reveal.isSuddenDeath
              ? `Sudden Death · Round ${reveal.roundNumber}`
              : `Round ${reveal.roundNumber}`}{' '}
            · Reveal
          </span>
          <h2 className="studio-reveal-word-pill">
            <span className="studio-reveal-word-pill__label">Word:</span>{' '}
            <span>{reveal.targetWord}</span>
          </h2>
        </div>

        <div className="studio-reveal-topbar__badges">
          {roundOutcomeText ? (
            <span
              className="studio-reveal-outcome-pill"
              data-testid="round-result-summary"
            >
              {roundOutcomeText}
            </span>
          ) : null}
          <span
            className={`studio-reveal-status-pill ${
              roundResult
                ? 'is-complete'
                : hasFailureState
                  ? 'is-paused'
                  : 'is-judging'
            }`}
            data-testid="reveal-status-badge"
          >
            {getHeaderBadgeText(roundResult, evaluationStatus, isRetrying)}
          </span>
        </div>
      </div>

      {/* Main Drawing Comparison Area */}
      {status === 'loading' ? (
        <div className="studio-reveal-grid" data-testid="reveal-loading">
          {orderedDrawings.map((entry, idx) => (
            <div key={entry.submissionId} className="contents">
              {idx === 1 ? (
                <div className="studio-reveal-vs" aria-hidden="true">
                  VS
                </div>
              ) : null}
              <div className="studio-reveal-skeleton" />
            </div>
          ))}
        </div>
      ) : null}

      {status === 'error' ? (
        <div
          role="alert"
          className="studio-reveal-error"
          data-testid="reveal-error"
        >
          {error ?? 'Unable to load revealed drawings. Please retry.'}
        </div>
      ) : null}

      {status === 'ready' ? (
        <div className="studio-reveal-grid" data-testid="reveal-drawings-grid">
          {firstDrawing ? renderCanvasCard(firstDrawing) : null}
          {secondDrawing ? (
            <>
              <div className="studio-reveal-vs" aria-hidden="true">
                VS
              </div>
              {renderCanvasCard(secondDrawing)}
            </>
          ) : null}
        </div>
      ) : null}

      {/* The Art Master's Verdict Card */}
      <section
        className="studio-verdict-card"
        aria-label="The Art Master's Verdict"
      >
        <header className="studio-verdict-card__head">
          <div className="studio-verdict-card__title-group">
            <img
              src={ART_MASTER_IMAGE_SRC}
              alt={ART_MASTER_IMAGE_ALT}
              className="studio-verdict-mascot"
            />
            <div>
              <h3 className="studio-verdict-card__title">
                The Art Master&apos;s Verdict
              </h3>
              <p className="studio-verdict-card__subtitle">
                Evaluated on 4 sketchbook criteria (100 pts max)
              </p>
            </div>
          </div>

          {roundOutcomeText ? (
            <span className="studio-reveal-outcome-pill">
              {roundOutcomeText}
            </span>
          ) : null}
        </header>

        {retryError ? (
          <p
            className="form-alert studio-verdict-alert"
            role="alert"
            data-testid="retry-error-alert"
          >
            {retryError}
          </p>
        ) : null}

        {!roundResult && hasFailureState && evaluationStatus ? (
          <div
            role="status"
            className="studio-verdict-paused"
            data-testid="evaluation-failure-banner"
          >
            <div className="studio-verdict-paused__content">
              <img
                src={ART_MASTER_IMAGE_SRC}
                alt=""
                className="studio-verdict-paused__mascot"
              />
              <div className="studio-verdict-paused__copy">
                <p className="studio-verdict-paused__msg">
                  {evaluationStatus.providerMessage ??
                    selfEvaluation?.message ??
                    'AI judging is temporarily unavailable. Your drawings are safely saved—please try again shortly.'}
                </p>
                {evaluationStatus.providerRetryAfterAt ? (
                  <p className="studio-verdict-paused__meta">
                    Retry available after{' '}
                    {new Date(
                      evaluationStatus.providerRetryAfterAt,
                    ).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                    .
                  </p>
                ) : selfEvaluation?.retryExhausted ? (
                  <p className="studio-verdict-paused__meta">
                    Manual retry limit reached for this round.
                  </p>
                ) : null}
              </div>
            </div>

            {selfEvaluation?.status === 'FAILED' &&
            selfEvaluation.manualRetryAvailable &&
            onRetrySubmission ? (
              <button
                type="button"
                className="studio-btn studio-btn--tertiary studio-btn--sm"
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

        {!roundResult && !hasFailureState ? (
          <div className="studio-verdict-judging">
            <img
              src={ART_MASTER_IMAGE_SRC}
              alt=""
              className="studio-verdict-judging__mascot"
            />
            <div className="studio-verdict-judging__copy">
              <div className="studio-verdict-judging__heading">
                <span>
                  {isRetrying
                    ? 'Retrying evaluation…'
                    : 'The Art Master is judging…'}
                </span>
                <span className="studio-verdict-dots" aria-hidden="true">
                  <span className="studio-verdict-dot studio-verdict-dot--1" />
                  <span className="studio-verdict-dot studio-verdict-dot--2" />
                  <span className="studio-verdict-dot studio-verdict-dot--3" />
                </span>
              </div>
              <p className="studio-verdict-judging__desc">
                Both drawings are safely submitted! Scoring recognizability, key
                visual features, relevance, and completeness…
              </p>
            </div>
          </div>
        ) : null}

        {roundResult ? (
          <div className="studio-verdict-grid">
            {firstDrawing
              ? renderPlayerVerdictCard(
                  firstDrawing.guestId,
                  firstDrawing.guestId === currentGuestId,
                )
              : null}

            <div className="studio-verdict-center">
              {firstDrawing && secondDrawing
                ? (() => {
                    const s1 = roundResult.results.find(
                      (r) => r.guestId === firstDrawing.guestId,
                    );
                    const s2 = roundResult.results.find(
                      (r) => r.guestId === secondDrawing.guestId,
                    );
                    if (!s1 || !s2) {
                      return null;
                    }
                    const diff = Math.abs(s1.roundScore - s2.roundScore);
                    return (
                      <>
                        <span className="studio-verdict-center__label">
                          {reveal.isSuddenDeath
                            ? 'Sudden Death'
                            : `Round ${reveal.roundNumber} Result`}
                        </span>
                        <div className="studio-verdict-center__scores">
                          <span>{s1.roundScore}</span>
                          <span className="studio-verdict-center__dash">—</span>
                          <span>{s2.roundScore}</span>
                        </div>
                        <span className="studio-verdict-center__delta">
                          {diff === 0
                            ? 'Scores are tied!'
                            : `+${diff} pt margin`}
                        </span>
                      </>
                    );
                  })()
                : null}
            </div>

            {secondDrawing
              ? renderPlayerVerdictCard(
                  secondDrawing.guestId,
                  secondDrawing.guestId === currentGuestId,
                )
              : null}
          </div>
        ) : null}
      </section>
    </section>
  );
}
