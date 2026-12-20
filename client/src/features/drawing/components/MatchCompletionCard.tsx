import type {
  MatchResultPayload,
  PlayerState,
  RematchUpdatedPayload,
  ResultsReturnUpdatedPayload,
} from '@draw-battle/shared';
import { useEffect, useState } from 'react';
import { MascotAvatar } from '../../../components/ui';
import { formatRemainingSeconds } from '../../room/roomHelpers';
import {
  ART_MASTER_IMAGE_ALT,
  ART_MASTER_IMAGE_SRC,
} from '../roundRevealAssets';

const VICTORY_SEEN_KEY_PREFIX = 'draw-battle:victory-seen:';

function formatMinuteCountdown(expiresAt: string, nowMs: number): string {
  const totalSeconds = formatRemainingSeconds(expiresAt, nowMs);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function hasSeenVictoryAnimation(matchId: string): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      window.sessionStorage.getItem(`${VICTORY_SEEN_KEY_PREFIX}${matchId}`) ===
        '1'
    );
  } catch {
    return false;
  }
}

function markVictoryAnimationSeen(matchId: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(
        `${VICTORY_SEEN_KEY_PREFIX}${matchId}`,
        '1',
      );
    }
  } catch {
    // Ignore storage access errors in restricted browsers.
  }
}

export interface MatchCompletionCardProps {
  readonly matchResult: MatchResultPayload;
  readonly players: ReadonlyArray<PlayerState>;
  readonly currentGuestId: string;
  readonly onLeaveRoom?: () => void;
  readonly isLeavingRoom?: boolean;
  readonly leaveError?: string | null;
  readonly rematch?: RematchUpdatedPayload | null;
  readonly onRequestRematch?: () => void;
  readonly onAcceptRematch?: () => void;
  readonly onDeclineRematch?: () => void;
  readonly isRematchBusy?: boolean;
  readonly rematchError?: string | null;
  readonly resultsReturn?: ResultsReturnUpdatedPayload | null;
  readonly onReturnToLobby?: () => void;
  readonly isReturningToLobby?: boolean;
  readonly returnError?: string | null;
  readonly isConnected?: boolean;
  readonly nowMs?: number;
}

/**
 * Standalone Concept B Match Victory / Match Complete screen driven by
 * `victory_animtion/` styling and authoritative `MatchResultPayload` state.
 * Never computes or overrides winner identity on the client, and never mounts
 * Round Reveal drawings or judging UI.
 */
export function MatchCompletionCard({
  matchResult,
  players,
  currentGuestId,
  onLeaveRoom,
  isLeavingRoom = false,
  leaveError = null,
  rematch = null,
  onRequestRematch,
  onAcceptRematch,
  onDeclineRematch,
  isRematchBusy = false,
  rematchError = null,
  resultsReturn = null,
  onReturnToLobby,
  isReturningToLobby = false,
  returnError = null,
  isConnected = true,
  nowMs = Date.now(),
}: MatchCompletionCardProps) {
  const [shouldAnimate] = useState(
    () =>
      matchResult.status === 'MATCH_COMPLETED' &&
      !hasSeenVictoryAnimation(matchResult.matchId),
  );

  useEffect(() => {
    if (matchResult.status === 'MATCH_COMPLETED') {
      markVictoryAnimationSeen(matchResult.matchId);
    }
  }, [matchResult.matchId, matchResult.status]);

  const hasReturnedToLobby = Boolean(
    resultsReturn?.status === 'pending' &&
    resultsReturn.returnedGuestIds.includes(currentGuestId),
  );
  const playerById = new Map(players.map((player) => [player.guestId, player]));

  const isInterrupted = matchResult.status === 'INTERRUPTED';
  const winnerPlayer = matchResult.winnerGuestId
    ? playerById.get(matchResult.winnerGuestId)
    : undefined;
  const winnerScoreEntry = matchResult.winnerGuestId
    ? matchResult.players.find((p) => p.guestId === matchResult.winnerGuestId)
    : undefined;
  const winnerName = matchResult.winnerGuestId
    ? (winnerPlayer?.username ??
      (matchResult.winnerGuestId === currentGuestId ? 'You' : 'Opponent'))
    : null;
  const isTie = !isInterrupted && winnerName === null;

  const sortedScoreEntries = [...matchResult.players].sort((a, b) => {
    if (a.guestId === matchResult.winnerGuestId) return -1;
    if (b.guestId === matchResult.winnerGuestId) return 1;
    if (a.guestId === currentGuestId) return -1;
    if (b.guestId === currentGuestId) return 1;
    return b.totalScore - a.totalScore;
  });

  const suddenDeathCount = matchResult.suddenDeathRoundsPlayed ?? 0;
  const suddenDeathSummary =
    suddenDeathCount > 0
      ? `${suddenDeathCount} Sudden Death Round${suddenDeathCount > 1 ? 's' : ''}`
      : 'Not Needed';

  const settledClass = shouldAnimate ? '' : 'is-settled';

  return (
    <section
      aria-live="polite"
      className={`studio-victory-card ${settledClass} ${isTie ? 'is-tie' : ''}`}
      data-testid="match-completion-card"
    >
      <div className="studio-victory-layout">
        {/* Left: Celebration Stage */}
        <div
          className={`studio-victory-stage ${settledClass}`}
          aria-label="Match celebration"
        >
          {!isInterrupted ? (
            <div className="studio-victory-burst" aria-hidden="true">
              {/* Pencil */}
              <svg
                viewBox="0 0 40 40"
                className="studio-supply studio-supply--pencil"
              >
                <rect
                  x="14"
                  y="6"
                  width="10"
                  height="22"
                  rx="2"
                  fill="var(--studio-tertiary)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.5"
                />
                <polygon
                  points="14,28 24,28 19,36"
                  fill="var(--studio-surface)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
                <rect
                  x="14"
                  y="4"
                  width="10"
                  height="5"
                  rx="1"
                  fill="var(--studio-secondary)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2"
                />
              </svg>
              {/* Paintbrush */}
              <svg
                viewBox="0 0 40 40"
                className="studio-supply studio-supply--brush"
              >
                <rect
                  x="16"
                  y="14"
                  width="8"
                  height="20"
                  rx="3"
                  fill="var(--studio-primary)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.5"
                />
                <path
                  d="M14 14 Q20 2 26 14 Z"
                  fill="var(--studio-tertiary)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
              </svg>
              {/* Mini Palette */}
              <svg
                viewBox="0 0 44 36"
                className="studio-supply studio-supply--palette"
              >
                <path
                  d="M22 4 C33 4 40 11 40 19 C40 27 32 32 23 32 C17 32 16 26 12 26 C7 26 4 22 4 17 C4 9 12 4 22 4 Z"
                  fill="var(--studio-canvas-paper)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.5"
                />
                <circle cx="15" cy="13" r="3" fill="var(--studio-secondary)" />
                <circle cx="25" cy="11" r="3" fill="var(--studio-primary)" />
                <circle cx="32" cy="18" r="3" fill="var(--studio-tertiary)" />
              </svg>
              {/* Crayon */}
              <svg
                viewBox="0 0 36 36"
                className="studio-supply studio-supply--crayon"
              >
                <rect
                  x="13"
                  y="10"
                  width="10"
                  height="20"
                  rx="2"
                  fill="var(--studio-secondary)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.5"
                />
                <polygon
                  points="14,10 22,10 18,3"
                  fill="var(--studio-secondary)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
              </svg>
              {/* Stars */}
              <svg
                viewBox="0 0 28 28"
                className="studio-supply studio-supply--star-a"
              >
                <path
                  d="M14 2 L17 10 L26 10 L19 15 L21 24 L14 19 L7 24 L9 15 L2 10 L11 10 Z"
                  fill="var(--studio-tertiary)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                />
              </svg>
              <svg
                viewBox="0 0 28 28"
                className="studio-supply studio-supply--star-b"
              >
                <path
                  d="M14 2 L17 10 L26 10 L19 15 L21 24 L14 19 L7 24 L9 15 L2 10 L11 10 Z"
                  fill="var(--studio-primary)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                />
              </svg>
              {/* Eraser */}
              <svg
                viewBox="0 0 32 24"
                className="studio-supply studio-supply--eraser"
              >
                <rect
                  x="3"
                  y="4"
                  width="26"
                  height="16"
                  rx="3"
                  fill="var(--studio-secondary-container)"
                  stroke="var(--studio-outline)"
                  strokeWidth="2.5"
                />
                <line
                  x1="14"
                  y1="4"
                  x2="14"
                  y2="20"
                  stroke="var(--studio-outline)"
                  strokeWidth="2"
                />
              </svg>
              {/* Paper Scrap / Squiggle */}
              <svg
                viewBox="0 0 36 24"
                className="studio-supply studio-supply--squiggle"
              >
                <path
                  d="M4 16 Q12 4 18 14 T32 10"
                  fill="none"
                  stroke="var(--studio-primary)"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                />
              </svg>
            </div>
          ) : null}

          <div className="studio-victory-heading">
            <span className="studio-victory-eyebrow">
              {isInterrupted ? 'Match Interrupted' : 'Match Complete'}
            </span>
            <h2
              className={`studio-victory-title ${
                isTie ? 'is-tie' : isInterrupted ? 'is-interrupted' : ''
              }`}
            >
              {isInterrupted
                ? 'Match Interrupted'
                : isTie
                  ? "IT'S A DRAW!"
                  : 'VICTORY!'}
            </h2>
            <p className="studio-victory-subtitle">
              {isInterrupted
                ? 'The match ended before all rounds finished.'
                : isTie
                  ? 'Both artists matched stroke for stroke!'
                  : 'The Art Master has chosen a champion!'}
            </p>
          </div>

          <div className="studio-victory-spotlights">
            <div className="studio-victory-mascot-box">
              <img
                src={ART_MASTER_IMAGE_SRC}
                alt={ART_MASTER_IMAGE_ALT}
                className="studio-victory-mascot-img"
              />
            </div>

            {!isInterrupted && winnerName ? (
              <div className="studio-victory-winner-card">
                {winnerPlayer?.avatar ? (
                  <MascotAvatar
                    avatar={winnerPlayer.avatar}
                    size="lg"
                    ring="primary"
                    alt=""
                  />
                ) : null}
                <div className="studio-victory-winner-copy">
                  <span className="studio-victory-champion-pill">Champion</span>
                  <span className="studio-victory-winner-name">
                    {winnerName}
                  </span>
                  {winnerScoreEntry ? (
                    <span className="studio-victory-winner-pts">
                      {winnerScoreEntry.totalScore} PTS
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}

            {isTie ? (
              <div className="studio-victory-tie-card">
                {sortedScoreEntries.map((entry, idx) => {
                  const player = playerById.get(entry.guestId);
                  return (
                    <div
                      key={entry.guestId}
                      className="studio-victory-tie-player"
                    >
                      {idx === 1 ? (
                        <span className="studio-victory-tie-vs">VS</span>
                      ) : null}
                      {player?.avatar ? (
                        <MascotAvatar avatar={player.avatar} size="md" alt="" />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {!isInterrupted && !isTie ? (
              <div className="studio-victory-trophy" aria-hidden="true">
                <svg viewBox="0 0 80 96" className="studio-victory-trophy__svg">
                  <path
                    d="M18 20 C6 20 6 42 20 44"
                    fill="none"
                    stroke="var(--studio-outline)"
                    strokeWidth="4"
                    strokeLinecap="round"
                  />
                  <path
                    d="M62 20 C74 20 74 42 60 44"
                    fill="none"
                    stroke="var(--studio-outline)"
                    strokeWidth="4"
                    strokeLinecap="round"
                  />
                  <path
                    d="M18 14 L62 14 L56 46 C54 56 46 62 40 62 C34 62 26 56 24 46 Z"
                    fill="var(--studio-tertiary)"
                    stroke="var(--studio-outline)"
                    strokeWidth="3.5"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M40 24 L43 32 L51 32 L45 37 L47 45 L40 40 L33 45 L35 37 L29 32 L37 32 Z"
                    fill="var(--studio-canvas-paper)"
                    stroke="var(--studio-outline)"
                    strokeWidth="2"
                    strokeLinejoin="round"
                  />
                  <rect
                    x="35"
                    y="62"
                    width="10"
                    height="14"
                    fill="var(--studio-tertiary)"
                    stroke="var(--studio-outline)"
                    strokeWidth="3"
                  />
                  <rect
                    x="22"
                    y="76"
                    width="36"
                    height="12"
                    rx="3"
                    fill="var(--studio-primary)"
                    stroke="var(--studio-outline)"
                    strokeWidth="3"
                  />
                </svg>
              </div>
            ) : null}
          </div>
        </div>

        {/* Right: Final Scoreboard & Summary */}
        <div className="studio-victory-board">
          <div className="studio-victory-board__head">
            <h3 className="studio-victory-board__title">Final Scoreboard</h3>
            <span className="studio-victory-board__meta">
              Cumulative Match Total
            </span>
          </div>

          <div className="studio-victory-rows">
            {sortedScoreEntries.map((entry, idx) => {
              const isWinner =
                !isInterrupted && entry.guestId === matchResult.winnerGuestId;
              const isSelf = entry.guestId === currentGuestId;
              const player = playerById.get(entry.guestId);
              const name = player?.username ?? (isSelf ? 'You' : 'Opponent');

              return (
                <div
                  key={entry.guestId}
                  className={`studio-victory-row ${
                    isWinner ? 'is-winner' : isTie ? 'is-tie' : 'is-runner'
                  } ${idx === 0 ? 'studio-victory-row--1' : 'studio-victory-row--2'}`}
                  data-testid={
                    isWinner ? 'match-winner-row' : 'match-participant-row'
                  }
                >
                  <div className="studio-victory-row__player">
                    {player?.avatar ? (
                      <MascotAvatar avatar={player.avatar} size="md" alt="" />
                    ) : null}
                    <div className="studio-victory-row__info">
                      <div className="studio-victory-row__name-row">
                        <span className="studio-victory-row__name">{name}</span>
                        <span
                          className={`studio-victory-row__badge ${
                            isWinner
                              ? 'is-champion'
                              : isTie
                                ? 'is-tied'
                                : 'is-runner'
                          }`}
                        >
                          {isWinner ? 'Champion' : isTie ? 'Tied' : 'Runner-up'}
                        </span>
                      </div>
                      <span className="studio-victory-row__sub">
                        {isSelf ? 'You' : 'Opponent'} •{' '}
                        {isTie
                          ? 'Shared 1st'
                          : isWinner
                            ? '1st Place'
                            : '2nd Place'}
                      </span>
                    </div>
                  </div>
                  <div className="studio-victory-row__score">
                    <span className="studio-victory-row__num">
                      {entry.totalScore}
                    </span>
                    <span className="studio-victory-row__pts">PTS</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="studio-victory-summary">
            <div className="studio-victory-summary__cell">
              <span className="studio-victory-summary__label">Format</span>
              <span className="studio-victory-summary__val">
                {matchResult.regularRoundsCompleted !== undefined
                  ? `${matchResult.regularRoundsCompleted} Regular Rounds`
                  : 'Completed'}
              </span>
            </div>
            <div className="studio-victory-summary__cell studio-victory-summary__cell--mid">
              <span className="studio-victory-summary__label">
                Sudden Death
              </span>
              <span className="studio-victory-summary__val">
                {suddenDeathSummary}
              </span>
            </div>
            <div className="studio-victory-summary__cell">
              <span className="studio-victory-summary__label">Outcome</span>
              <span className="studio-victory-summary__val is-accent">
                {isInterrupted
                  ? 'Interrupted'
                  : isTie
                    ? 'Match Draw'
                    : `${winnerName} Wins`}
              </span>
            </div>
          </div>

          {/* Rematch & Return Banners */}
          {rematch?.status === 'pending' ? (
            <div
              className="studio-victory-banner"
              role="status"
              data-testid="rematch-pending-banner"
            >
              {rematch.acceptedGuestIds.includes(currentGuestId) ? (
                <span data-testid="rematch-waiting-banner">
                  Waiting for opponent to accept rematch
                  {rematch.expiresAt
                    ? ` (${formatRemainingSeconds(rematch.expiresAt, nowMs)}s)`
                    : ''}
                  …
                </span>
              ) : (
                <>
                  <span className="font-semibold">
                    {playerById.get(rematch.requestedByGuestId ?? '')
                      ?.username ?? 'Opponent'}{' '}
                    wants a rematch
                    {rematch.expiresAt
                      ? ` (${formatRemainingSeconds(rematch.expiresAt, nowMs)}s)`
                      : ''}
                  </span>
                  <div className="studio-victory-banner__btns">
                    <button
                      type="button"
                      className="studio-btn studio-btn--primary studio-btn--sm"
                      disabled={!isConnected || isRematchBusy}
                      data-testid="accept-rematch-btn"
                      onClick={onAcceptRematch}
                    >
                      Accept Rematch
                    </button>
                    <button
                      type="button"
                      className="studio-btn studio-btn--neutral studio-btn--sm"
                      disabled={!isConnected || isRematchBusy}
                      data-testid="decline-rematch-btn"
                      onClick={onDeclineRematch}
                    >
                      Decline
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : rematch?.status === 'declined' ||
            rematch?.status === 'expired' ? (
            <div
              className="banner banner-info"
              role="status"
              data-testid="rematch-ended-banner"
            >
              <span>
                {rematch.status === 'declined'
                  ? 'Rematch declined — returning to lobby…'
                  : 'Rematch request timed out — returning to lobby…'}
              </span>
            </div>
          ) : null}

          {resultsReturn?.status === 'pending' ? (
            <div
              className="banner banner-info"
              role="status"
              data-testid="results-return-banner"
            >
              <span>
                {hasReturnedToLobby
                  ? `Waiting for opponent to return to lobby${
                      resultsReturn.expiresAt
                        ? ` (${formatMinuteCountdown(resultsReturn.expiresAt, nowMs)})`
                        : ''
                    }…`
                  : `Opponent returned to the lobby${
                      resultsReturn.expiresAt
                        ? ` — returning automatically in ${formatMinuteCountdown(resultsReturn.expiresAt, nowMs)}`
                        : ''
                    }.`}
              </span>
            </div>
          ) : null}

          {returnError ? (
            <p
              className="form-alert"
              role="alert"
              data-testid="return-lobby-error"
            >
              {returnError}
            </p>
          ) : null}

          {rematchError ? (
            <p className="form-alert" role="alert" data-testid="rematch-error">
              {rematchError}
            </p>
          ) : null}

          {leaveError ? (
            <p className="form-alert" role="alert">
              {leaveError}
            </p>
          ) : null}

          {/* Clear 3-tier action hierarchy: Leave Room < Return to Lobby < Play Again */}
          {onLeaveRoom ||
          onReturnToLobby ||
          (onRequestRematch &&
            matchResult.status === 'MATCH_COMPLETED' &&
            (!rematch || rematch.status !== 'pending')) ? (
            <div className="studio-victory-actions">
              {onLeaveRoom ? (
                <button
                  type="button"
                  className="studio-btn studio-btn--neutral studio-btn--sm"
                  disabled={isLeavingRoom}
                  data-testid="leave-completed-room-btn"
                  onClick={onLeaveRoom}
                >
                  {isLeavingRoom ? 'Leaving…' : 'Leave Room'}
                </button>
              ) : null}
              {onReturnToLobby && !hasReturnedToLobby ? (
                <button
                  type="button"
                  className="studio-btn studio-btn--neutral studio-btn--md"
                  disabled={
                    !isConnected ||
                    isReturningToLobby ||
                    isLeavingRoom ||
                    isRematchBusy
                  }
                  data-testid="return-to-lobby-btn"
                  onClick={onReturnToLobby}
                >
                  {isReturningToLobby ? 'Returning…' : 'Return to Lobby'}
                </button>
              ) : null}
              {onRequestRematch &&
              matchResult.status === 'MATCH_COMPLETED' &&
              (!rematch || rematch.status !== 'pending') &&
              !hasReturnedToLobby ? (
                <button
                  type="button"
                  className="studio-btn studio-btn--primary studio-btn--md"
                  disabled={
                    !isConnected ||
                    isRematchBusy ||
                    isLeavingRoom ||
                    isReturningToLobby
                  }
                  data-testid="play-again-btn"
                  onClick={onRequestRematch}
                >
                  {isRematchBusy ? 'Requesting…' : 'Play Again'}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
