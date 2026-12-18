import {
  IN_ROUND_ALLOWED_STATUSES,
  PRESET_MESSAGES,
  TEXT_CHAT_ALLOWED_STATUSES,
  type LobbyChatMessage,
  type MatchStatus,
  type PlayerState,
  type PresetMessageId,
  type PresetMessagePayload,
} from '@draw-battle/shared';
import { useState } from 'react';
import { getErrorMessage } from '../../../utils/errors';
import { LobbyChatPanel } from '../../room/LobbyChatPanel';

export interface MatchChatPanelProps {
  readonly roomId: string;
  readonly roomStatus: MatchStatus;
  readonly currentGuestId: string;
  readonly players: ReadonlyArray<PlayerState>;
  readonly chatMessages: LobbyChatMessage[];
  readonly presetMessages: ReadonlyArray<PresetMessagePayload>;
  readonly isLoadingChat: boolean;
  readonly isConnected: boolean;
  readonly onSendPreset?: (presetId: PresetMessageId) => Promise<void>;
  readonly defaultExpanded?: boolean;
}

const PRESET_ENTRIES = Object.entries(PRESET_MESSAGES) as ReadonlyArray<
  readonly [PresetMessageId, string]
>;

/**
 * Collapsible, responsive in-match chat panel:
 * - Active rounds / Sudden Death: approved quick preset messages only.
 * - Results / match completed: full-text chat and reporting via LobbyChatPanel.
 */
export function MatchChatPanel({
  roomId,
  roomStatus,
  currentGuestId,
  players,
  chatMessages,
  presetMessages,
  isLoadingChat,
  isConnected,
  onSendPreset,
  defaultExpanded = false,
}: MatchChatPanelProps) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const [isSendingPreset, setIsSendingPreset] = useState(false);
  const [presetError, setPresetError] = useState<string | null>(null);

  const isPresetOnlyMode = (
    IN_ROUND_ALLOWED_STATUSES as ReadonlyArray<string>
  ).includes(roomStatus);
  const isTextChatMode = (
    TEXT_CHAT_ALLOWED_STATUSES as ReadonlyArray<string>
  ).includes(roomStatus);

  if (!isPresetOnlyMode && !isTextChatMode) {
    return null;
  }

  const playerNameById = new Map(
    players.map((player) => [player.guestId, player.username]),
  );
  const messageCount = isPresetOnlyMode
    ? presetMessages.length
    : chatMessages.length;

  async function handlePresetClick(presetId: PresetMessageId) {
    if (!onSendPreset || !isConnected || isSendingPreset) {
      return;
    }
    setPresetError(null);
    setIsSendingPreset(true);
    try {
      await onSendPreset(presetId);
    } catch (error) {
      setPresetError(getErrorMessage(error, 'Unable to send quick message.'));
    } finally {
      setIsSendingPreset(false);
    }
  }

  return (
    <aside
      aria-label="In-match chat"
      className="flex flex-col gap-2 rounded-2xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-3"
      data-testid="match-chat-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="btn btn-secondary btn-sm flex w-full items-center justify-between gap-2"
          aria-expanded={isExpanded}
          data-testid="match-chat-toggle-btn"
          onClick={() => setIsExpanded((prev) => !prev)}
        >
          <span>{isPresetOnlyMode ? 'Quick Chat' : 'Match Chat'}</span>
          <span className="rounded-full bg-[var(--db-surface,#FFFFFF)] px-2 py-0.5 text-xs font-bold">
            {messageCount} {isExpanded ? '▲' : '▼'}
          </span>
        </button>
      </div>

      {isExpanded ? (
        <div className="flex flex-col gap-2 pt-1" data-testid="match-chat-body">
          {isPresetOnlyMode ? (
            <div className="flex flex-col gap-2" data-testid="preset-chat-mode">
              <div className="flex flex-wrap gap-1.5">
                {PRESET_ENTRIES.map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    className="rounded-xl border border-[var(--db-border-strong,#242238)] bg-[var(--db-surface,#FFFFFF)] px-2.5 py-1 text-xs font-semibold text-[var(--db-ink,#242238)] disabled:opacity-50"
                    disabled={!isConnected || isSendingPreset || !onSendPreset}
                    data-testid={`preset-msg-btn-${id}`}
                    onClick={() => void handlePresetClick(id)}
                  >
                    {text}
                  </button>
                ))}
              </div>

              {presetMessages.length > 0 ? (
                <div
                  className="flex max-h-32 flex-col gap-1 overflow-y-auto rounded-xl border border-[var(--db-border,#E5E7EB)] bg-[var(--db-surface,#FFFFFF)] p-2 text-xs"
                  aria-live="polite"
                  data-testid="preset-chat-feed"
                >
                  {presetMessages.slice(-8).map((msg, idx) => (
                    <div
                      key={
                        msg.id ?? `${msg.senderGuestId}-${msg.sentAt}-${idx}`
                      }
                    >
                      <span className="font-bold">
                        {msg.senderGuestId === currentGuestId
                          ? 'You'
                          : (playerNameById.get(msg.senderGuestId) ??
                            msg.senderUsername ??
                            'Opponent')}
                        :
                      </span>{' '}
                      <span>{msg.text}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {presetError ? (
                <p
                  className="form-alert"
                  role="alert"
                  data-testid="preset-chat-error"
                >
                  {presetError}
                </p>
              ) : null}
            </div>
          ) : (
            <LobbyChatPanel
              roomId={roomId}
              currentGuestId={currentGuestId}
              messages={chatMessages}
              isLoading={isLoadingChat}
              isConnected={isConnected}
            />
          )}
        </div>
      ) : null}
    </aside>
  );
}
