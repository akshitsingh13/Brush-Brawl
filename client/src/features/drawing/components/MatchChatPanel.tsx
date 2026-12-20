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
  readonly embedded?: boolean;
  readonly popover?: boolean;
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
  embedded = false,
  popover = false,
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
      className={
        embedded
          ? 'studio-quick-chat studio-quick-chat--embedded'
          : popover
            ? 'studio-quick-chat studio-quick-chat--popover'
            : 'studio-quick-chat'
      }
      data-testid="match-chat-panel"
    >
      <div className="studio-quick-chat__head">
        <button
          type="button"
          className={
            embedded
              ? 'studio-quick-chat__toggle'
              : 'studio-btn studio-btn--neutral studio-btn--sm'
          }
          aria-expanded={isExpanded}
          data-testid="match-chat-toggle-btn"
          onClick={() => setIsExpanded((prev) => !prev)}
        >
          <span>{isPresetOnlyMode ? 'Quick Chat' : 'Match Chat'}</span>
          <span className="studio-quick-chat__meta">
            {messageCount} {isExpanded ? '▲' : '▼'}
          </span>
        </button>
      </div>

      {isExpanded ? (
        <div
          className={
            embedded
              ? 'studio-quick-chat__body'
              : popover
                ? 'studio-quick-chat__popover-body'
                : 'flex flex-col gap-2 pt-1'
          }
          data-testid="match-chat-body"
        >
          {isPresetOnlyMode ? (
            <div
              className="studio-quick-chat__preset-mode"
              data-testid="preset-chat-mode"
            >
              <div className="studio-quick-chat__presets">
                {PRESET_ENTRIES.map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    className="studio-quick-chat__preset-btn"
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
                  className="studio-quick-chat__feed"
                  aria-live="polite"
                  data-testid="preset-chat-feed"
                >
                  {presetMessages.map((msg, idx) => (
                    <div
                      key={
                        msg.id ?? `${msg.senderGuestId}-${msg.sentAt}-${idx}`
                      }
                      className="studio-quick-chat__message"
                    >
                      <span className="studio-quick-chat__sender">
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
                  className="form-alert studio-quick-chat__error"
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
