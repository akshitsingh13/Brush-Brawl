import {
  CHAT_MESSAGE_MAX_LENGTH,
  REPORT_REASONS,
  sendChatMessageRequestSchema,
  type LobbyChatMessage,
  type PlayerState,
  type ReportReason,
} from '@draw-battle/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MascotAvatar, StudioButton } from '../../components/ui';
import { sendLobbyChat, submitChatReport } from '../../services/api';

const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  harassment: 'Harassment',
  inappropriate_content: 'Inappropriate content',
  spam: 'Spam',
  other: 'Other',
};

export interface LobbyChatPanelProps {
  roomId: string;
  currentGuestId: string;
  players?: ReadonlyArray<PlayerState>;
  messages: LobbyChatMessage[];
  isLoading: boolean;
  isConnected: boolean;
}

export function LobbyChatPanel({
  roomId,
  currentGuestId,
  players = [],
  messages,
  isLoading,
  isConnected,
}: LobbyChatPanelProps) {
  const [text, setText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reportingMessageId, setReportingMessageId] = useState<string | null>(
    null,
  );
  const [reportReason, setReportReason] = useState<ReportReason>('harassment');
  const [isReporting, setIsReporting] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportNotice, setReportNotice] = useState<string | null>(null);
  const [reportedMessageIds, setReportedMessageIds] = useState<Set<string>>(
    () => new Set(),
  );
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setReportingMessageId(null);
    setReportError(null);
    setReportNotice(null);
    setReportedMessageIds(new Set());
  }, [roomId]);

  useEffect(() => {
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  async function handleSubmitReport(
    event: FormEvent<HTMLFormElement>,
    messageId: string,
  ) {
    event.preventDefault();
    if (isReporting) {
      return;
    }
    setReportError(null);
    setReportNotice(null);
    setIsReporting(true);
    try {
      await submitChatReport(roomId, messageId, reportReason);
      setReportedMessageIds((prev) => new Set(prev).add(messageId));
      setReportingMessageId(null);
      setReportNotice('Report submitted privately.');
    } catch (err) {
      setReportError(
        err instanceof Error ? err.message : 'Failed to submit report.',
      );
    } finally {
      setIsReporting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSending || !isConnected) {
      return;
    }

    const parsed = sendChatMessageRequestSchema.safeParse({ text });
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.message ??
          `Enter a message up to ${CHAT_MESSAGE_MAX_LENGTH} characters.`,
      );
      return;
    }

    setError(null);
    setIsSending(true);
    try {
      await sendLobbyChat(roomId, parsed.data.text);
      setText('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to send chat message.',
      );
    } finally {
      setIsSending(false);
    }
  }

  return (
    <aside
      className="studio-lobby__chat"
      aria-labelledby="lobby-chat-heading"
      data-testid="lobby-chat-panel"
    >
      <div>
        <div className="studio-chat__header">
          <h2 id="lobby-chat-heading" className="studio-chat__title">
            Studio Chat
          </h2>
          <span
            className={`studio-chat__live ${isConnected ? '' : 'studio-chat__live--off'}`}
          >
            {isConnected ? 'LIVE' : 'OFFLINE'}
          </span>
        </div>
        <p className="studio-hint" style={{ marginTop: '6px' }}>
          Max {CHAT_MESSAGE_MAX_LENGTH} chars · 1 msg / 3s
        </p>
      </div>

      <div
        ref={listRef}
        className="studio-chat__messages"
        role="log"
        aria-live="polite"
        data-testid="lobby-chat-messages"
      >
        {isLoading ? (
          <p className="studio-hint">Loading chat…</p>
        ) : messages.length === 0 ? (
          <p className="studio-hint">No messages yet. Say hello!</p>
        ) : (
          messages.map((msg) => {
            const liveSender = players.find(
              (p) => p.guestId === msg.senderGuestId,
            );
            const senderUsername = liveSender?.username ?? msg.senderUsername;
            const senderAvatar = liveSender?.avatar ?? msg.senderAvatar;
            const isSelf = msg.senderGuestId === currentGuestId;
            const isReported = reportedMessageIds.has(msg.id);
            const isEditingReport = reportingMessageId === msg.id;
            return (
              <div
                key={msg.id}
                className={`studio-chat__bubble ${isSelf ? 'studio-chat__bubble--self' : ''}`}
                data-testid={`chat-message-${msg.id}`}
              >
                <div className="studio-chat__bubble-meta">
                  <span className="studio-chat__sender">
                    <MascotAvatar avatar={senderAvatar} size="sm" alt="" />
                    <strong>{senderUsername}</strong>
                    {isSelf ? <span>(You)</span> : null}
                  </span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <time
                      className="studio-hint"
                      dateTime={msg.createdAt}
                      style={{ fontFamily: 'var(--font-mono)' }}
                    >
                      {new Date(msg.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                    {!isSelf ? (
                      isReported ? (
                        <span className="studio-hint">Reported</span>
                      ) : (
                        <button
                          type="button"
                          className="studio-link-btn"
                          aria-label={`Report message from ${senderUsername}`}
                          disabled={isReporting}
                          onClick={() => {
                            setReportError(null);
                            setReportNotice(null);
                            setReportReason('harassment');
                            setReportingMessageId(
                              isEditingReport ? null : msg.id,
                            );
                          }}
                        >
                          Report
                        </button>
                      )
                    ) : null}
                  </span>
                </div>
                <p className="studio-chat__bubble-text">{msg.text}</p>
                {isEditingReport ? (
                  <form
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '6px',
                      marginTop: '8px',
                    }}
                    onSubmit={(e) => void handleSubmitReport(e, msg.id)}
                    data-testid="chat-report-form"
                  >
                    <label
                      className="sr-only"
                      htmlFor={`report-reason-${msg.id}`}
                    >
                      Report reason
                    </label>
                    <select
                      id={`report-reason-${msg.id}`}
                      className="studio-input"
                      style={{ minHeight: '36px', padding: '6px 10px' }}
                      value={reportReason}
                      disabled={isReporting}
                      onChange={(e) =>
                        setReportReason(e.target.value as ReportReason)
                      }
                    >
                      {REPORT_REASONS.map((reason) => (
                        <option key={reason} value={reason}>
                          {REPORT_REASON_LABELS[reason]}
                        </option>
                      ))}
                    </select>
                    <StudioButton
                      type="submit"
                      variant="danger"
                      size="sm"
                      disabled={isReporting}
                    >
                      {isReporting ? 'Submitting…' : 'Submit Report'}
                    </StudioButton>
                    <StudioButton
                      variant="neutral"
                      size="sm"
                      disabled={isReporting}
                      onClick={() => {
                        setReportingMessageId(null);
                        setReportError(null);
                      }}
                    >
                      Cancel
                    </StudioButton>
                    {reportError ? (
                      <p className="studio-alert" role="alert">
                        {reportError}
                      </p>
                    ) : null}
                  </form>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {reportNotice ? (
        <p className="studio-hint" role="status">
          {reportNotice}
        </p>
      ) : null}

      {error ? (
        <p
          className="studio-alert"
          role="alert"
          style={{ marginBottom: '8px' }}
        >
          {error}
        </p>
      ) : null}

      <form
        className="studio-chat__composer"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <label className="sr-only" htmlFor="lobby-chat-input">
          Lobby chat message
        </label>
        <input
          id="lobby-chat-input"
          type="text"
          className="studio-chat__input"
          value={text}
          maxLength={CHAT_MESSAGE_MAX_LENGTH}
          placeholder={
            isConnected ? 'Say something…' : 'Reconnect to send chat messages…'
          }
          disabled={isSending || !isConnected}
          onChange={(e) => {
            setText(e.target.value);
            if (error) {
              setError(null);
            }
          }}
        />
        <span
          className="studio-hint"
          style={{ fontFamily: 'var(--font-mono)', flexShrink: 0 }}
        >
          {text.length}/{CHAT_MESSAGE_MAX_LENGTH}
        </span>
        <button
          type="submit"
          className="studio-chat__send"
          aria-label="Send message"
          title={isSending ? 'Sending…' : 'Send'}
          disabled={isSending || !isConnected || text.trim().length === 0}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m22 2-7 20-4-9-9-4Z" />
            <path d="M22 2 11 13" />
          </svg>
        </button>
      </form>
    </aside>
  );
}
