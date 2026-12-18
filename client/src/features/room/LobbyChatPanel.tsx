import {
  CHAT_MESSAGE_MAX_LENGTH,
  REPORT_REASONS,
  sendChatMessageRequestSchema,
  type LobbyChatMessage,
  type PlayerState,
  type ReportReason,
} from '@draw-battle/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { sendLobbyChat, submitChatReport } from '../../services/api';
import { AVATAR_DISPLAY } from '../guest/avatarDisplay';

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
    <section
      className="panel-card chat-panel"
      aria-labelledby="lobby-chat-heading"
      data-testid="lobby-chat-panel"
    >
      <div className="chat-header">
        <h2 id="lobby-chat-heading" className="panel-title">
          Lobby Chat
        </h2>
        <span className="field-hint">
          Max {CHAT_MESSAGE_MAX_LENGTH} chars · 1 msg / 3s
        </span>
      </div>

      <div
        ref={listRef}
        className="chat-messages"
        role="log"
        aria-live="polite"
        data-testid="lobby-chat-messages"
      >
        {isLoading ? (
          <p className="chat-empty">Loading chat…</p>
        ) : messages.length === 0 ? (
          <p className="chat-empty">No messages yet. Say hello!</p>
        ) : (
          messages.map((msg) => {
            const liveSender = players.find(
              (p) => p.guestId === msg.senderGuestId,
            );
            const senderUsername = liveSender?.username ?? msg.senderUsername;
            const senderAvatar = liveSender?.avatar ?? msg.senderAvatar;
            const avatar = AVATAR_DISPLAY[senderAvatar];
            const isSelf = msg.senderGuestId === currentGuestId;
            const isReported = reportedMessageIds.has(msg.id);
            const isEditingReport = reportingMessageId === msg.id;
            return (
              <div
                key={msg.id}
                className={`chat-message ${isSelf ? 'chat-message--self' : ''}`}
                data-testid={`chat-message-${msg.id}`}
              >
                <div className="chat-message-meta">
                  <span className="chat-message-sender">
                    <span aria-hidden="true">{avatar.symbol}</span>{' '}
                    <strong>{senderUsername}</strong>
                    {isSelf ? <span className="tag tag-self">You</span> : null}
                  </span>
                  <span className="chat-message-actions">
                    <time
                      className="chat-message-time"
                      dateTime={msg.createdAt}
                    >
                      {new Date(msg.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                    {!isSelf ? (
                      isReported ? (
                        <span className="chat-reported-tag">Reported</span>
                      ) : (
                        <button
                          type="button"
                          className="btn-link-subtle"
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
                <p className="chat-message-text">{msg.text}</p>
                {isEditingReport ? (
                  <form
                    className="chat-report-form"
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
                      className="text-input chat-report-select"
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
                    <button
                      type="submit"
                      className="btn btn-destructive btn-sm"
                      disabled={isReporting}
                    >
                      {isReporting ? 'Submitting…' : 'Submit Report'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-tertiary btn-sm"
                      disabled={isReporting}
                      onClick={() => {
                        setReportingMessageId(null);
                        setReportError(null);
                      }}
                    >
                      Cancel
                    </button>
                    {reportError ? (
                      <p className="form-alert chat-report-error" role="alert">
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
        <p className="field-hint chat-report-status" role="status">
          {reportNotice}
        </p>
      ) : null}

      {error ? (
        <p className="form-alert" role="alert">
          {error}
        </p>
      ) : null}

      <form className="chat-form" onSubmit={(e) => void handleSubmit(e)}>
        <label className="sr-only" htmlFor="lobby-chat-input">
          Lobby chat message
        </label>
        <input
          id="lobby-chat-input"
          type="text"
          className="text-input"
          value={text}
          maxLength={CHAT_MESSAGE_MAX_LENGTH}
          placeholder={
            isConnected ? 'Type a message…' : 'Reconnect to send chat messages…'
          }
          disabled={isSending || !isConnected}
          onChange={(e) => {
            setText(e.target.value);
            if (error) {
              setError(null);
            }
          }}
        />
        <span className="chat-char-count numeric-value">
          {text.length}/{CHAT_MESSAGE_MAX_LENGTH}
        </span>
        <button
          type="submit"
          className="btn btn-secondary"
          disabled={isSending || !isConnected || text.trim().length === 0}
        >
          {isSending ? 'Sending…' : 'Send'}
        </button>
      </form>
    </section>
  );
}
