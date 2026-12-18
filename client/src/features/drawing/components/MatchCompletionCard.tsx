import type {
  MatchResultPayload,
  PlayerState,
  RematchUpdatedPayload,
  ResultsReturnUpdatedPayload,
} from '@draw-battle/shared';
import { formatRemainingSeconds } from '../../room/roomHelpers';

function formatMinuteCountdown(expiresAt: string, nowMs: number): string {
  const totalSeconds = formatRemainingSeconds(expiresAt, nowMs);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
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
 * Displays the server-declared match winner and final cumulative scores.
 * Never computes or overrides winner identity on the client.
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
  const hasReturnedToLobby = Boolean(
    resultsReturn?.status === 'pending' &&
    resultsReturn.returnedGuestIds.includes(currentGuestId),
  );
  const playerNameById = new Map(
    players.map((player) => [player.guestId, player.username]),
  );

  const winnerName = matchResult.winnerGuestId
    ? (playerNameById.get(matchResult.winnerGuestId) ??
      (matchResult.winnerGuestId === currentGuestId ? 'You' : 'Opponent'))
    : null;
  const didCurrentUserWin = matchResult.winnerGuestId === currentGuestId;

  return (
    <section
      aria-live="polite"
      className="flex flex-col gap-4 rounded-3xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-6 shadow-[0_4px_0_var(--db-border-strong,#242238)]"
      style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}
      data-testid="match-completion-card"
    >
      <header
        className="flex flex-wrap items-center justify-between gap-2"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
        }}
      >
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-[var(--db-ink-muted,#6B7280)]">
            {matchResult.status === 'INTERRUPTED'
              ? 'Match Interrupted'
              : 'Match Complete'}
            {matchResult.suddenDeathRoundsPlayed &&
            matchResult.suddenDeathRoundsPlayed > 0
              ? ` · ${matchResult.suddenDeathRoundsPlayed} Sudden Death Round${matchResult.suddenDeathRoundsPlayed > 1 ? 's' : ''}`
              : ''}
          </p>
          <h2 className="text-2xl font-extrabold text-[var(--db-ink,#242238)]">
            {matchResult.status === 'INTERRUPTED'
              ? 'Match Interrupted'
              : winnerName
                ? didCurrentUserWin
                  ? 'Victory!'
                  : `${winnerName} Wins`
                : 'Match Draw'}
          </h2>
        </div>
        {matchResult.regularRoundsCompleted !== undefined ? (
          <span className="rounded-full border border-[var(--db-border-strong,#242238)] bg-[var(--db-surface,#FFFFFF)] px-3 py-1 text-xs font-semibold text-[var(--db-ink,#242238)]">
            {matchResult.regularRoundsCompleted} Regular Rounds
          </span>
        ) : null}
      </header>

      <div
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
        style={{ display: 'grid', gap: '0.75rem' }}
      >
        {matchResult.players.map((player) => {
          const isWinner = player.guestId === matchResult.winnerGuestId;
          const isSelf = player.guestId === currentGuestId;
          const name =
            playerNameById.get(player.guestId) ?? (isSelf ? 'You' : 'Opponent');
          return (
            <div
              key={player.guestId}
              className="flex items-center justify-between rounded-2xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-surface,#FFFFFF)] px-4 py-3"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
              }}
              data-testid={
                isWinner ? 'match-winner-row' : 'match-participant-row'
              }
            >
              <div
                className="flex items-center gap-2"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                }}
              >
                <span className="font-bold text-[var(--db-ink,#242238)]">
                  {name}
                </span>
                {isSelf ? (
                  <span className="status-pill status-ready">You</span>
                ) : null}
                {isWinner ? (
                  <span className="status-pill status-ready">Winner</span>
                ) : null}
              </div>
              <span className="text-lg font-extrabold text-[var(--db-ink,#242238)]">
                {player.totalScore}
              </span>
            </div>
          );
        })}
      </div>

      {rematch?.status === 'pending' ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-surface,#FFFFFF)] px-4 py-3 text-sm"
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
                {playerNameById.get(rematch.requestedByGuestId ?? '') ??
                  'Opponent'}{' '}
                wants a rematch
                {rematch.expiresAt
                  ? ` (${formatRemainingSeconds(rematch.expiresAt, nowMs)}s)`
                  : ''}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!isConnected || isRematchBusy}
                  data-testid="accept-rematch-btn"
                  onClick={onAcceptRematch}
                >
                  Accept Rematch
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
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
      ) : rematch?.status === 'declined' || rematch?.status === 'expired' ? (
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
        <p className="form-alert" role="alert" data-testid="return-lobby-error">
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

      {onLeaveRoom ||
      onReturnToLobby ||
      (onRequestRematch &&
        matchResult.status === 'MATCH_COMPLETED' &&
        (!rematch || rematch.status !== 'pending')) ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
            gap: '0.75rem',
          }}
        >
          {onRequestRematch &&
          matchResult.status === 'MATCH_COMPLETED' &&
          (!rematch || rematch.status !== 'pending') &&
          !hasReturnedToLobby ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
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
          {onReturnToLobby && !hasReturnedToLobby ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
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
          {onLeaveRoom ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isLeavingRoom}
              data-testid="leave-completed-room-btn"
              onClick={onLeaveRoom}
            >
              {isLeavingRoom ? 'Leaving…' : 'Leave Room'}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
