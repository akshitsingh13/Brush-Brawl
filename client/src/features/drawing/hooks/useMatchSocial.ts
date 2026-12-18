import {
  reactionReceivedPayloadSchema,
  rematchUpdatedPayloadSchema,
  resultsReturnUpdatedPayloadSchema,
  SOCKET_EVENTS,
  type ReactionEmoji,
  type ReactionReceivedPayload,
  type RematchAction,
  type RematchUpdatedPayload,
  type ResultsReturnUpdatedPayload,
  type SocketAck,
} from '@draw-battle/shared';
import { useCallback, useEffect, useState } from 'react';
import { getErrorMessage } from '../../../utils/errors';
import type { TypedClientSocket } from '../../room/useRoomSocket';

const MAX_VISIBLE_REACTIONS = 10;

export interface UseMatchReactionsOptions {
  readonly socket: TypedClientSocket | null;
  readonly roomId: string;
  readonly isConnected: boolean;
}

export function useMatchReactions({
  socket,
  roomId,
  isConnected,
}: UseMatchReactionsOptions) {
  const [reactions, setReactions] = useState<ReactionReceivedPayload[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setReactions([]);
    setError(null);
  }, [roomId]);

  useEffect(() => {
    if (!socket) {
      return;
    }

    const handleReactionReceived = (raw: unknown) => {
      const parsed = reactionReceivedPayloadSchema.safeParse(raw);
      if (!parsed.success || parsed.data.roomId !== roomId) {
        return;
      }
      setReactions((prev) => {
        if (
          parsed.data.id &&
          prev.some((existing) => existing.id === parsed.data.id)
        ) {
          return prev;
        }
        return [...prev, parsed.data].slice(-MAX_VISIBLE_REACTIONS);
      });
    };

    socket.on(SOCKET_EVENTS.REACTION_RECEIVED, handleReactionReceived);
    return () => {
      socket.off(SOCKET_EVENTS.REACTION_RECEIVED, handleReactionReceived);
    };
  }, [roomId, socket]);

  const sendReaction = useCallback(
    async (emoji: ReactionEmoji): Promise<void> => {
      if (!socket || !isConnected || isSending) {
        return;
      }
      setError(null);
      setIsSending(true);
      try {
        await new Promise<void>((resolve, reject) => {
          socket.emit(
            SOCKET_EVENTS.REACTION_SEND,
            { roomId, emoji },
            (response: SocketAck<ReactionReceivedPayload>) => {
              if (!response?.ok) {
                reject(
                  new Error(
                    response?.error?.message ?? 'Unable to send reaction.',
                  ),
                );
                return;
              }
              resolve();
            },
          );
        });
      } catch (err) {
        setError(getErrorMessage(err, 'Unable to send reaction.'));
      } finally {
        setIsSending(false);
      }
    },
    [isConnected, isSending, roomId, socket],
  );

  return {
    reactions,
    isSending,
    error,
    sendReaction,
  };
}

export interface UseMatchRematchOptions {
  readonly socket: TypedClientSocket | null;
  readonly roomId: string;
  readonly isConnected: boolean;
  readonly recoveredRematch?: RematchUpdatedPayload | null;
}

export function useMatchRematch({
  socket,
  roomId,
  isConnected,
  recoveredRematch = null,
}: UseMatchRematchOptions) {
  const [rematch, setRematch] = useState<RematchUpdatedPayload | null>(
    recoveredRematch,
  );
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRematch(null);
    setError(null);
  }, [roomId]);

  useEffect(() => {
    if (recoveredRematch !== undefined) {
      setRematch(recoveredRematch);
    }
  }, [recoveredRematch]);

  useEffect(() => {
    if (!socket) {
      return;
    }

    const handleRematchUpdated = (raw: unknown) => {
      const parsed = rematchUpdatedPayloadSchema.safeParse(raw);
      if (!parsed.success || parsed.data.roomId !== roomId) {
        return;
      }
      setRematch(parsed.data);
      setError(null);
    };

    socket.on(SOCKET_EVENTS.REMATCH_UPDATED, handleRematchUpdated);
    return () => {
      socket.off(SOCKET_EVENTS.REMATCH_UPDATED, handleRematchUpdated);
    };
  }, [roomId, socket]);

  const sendRematchAction = useCallback(
    async (action: RematchAction): Promise<void> => {
      if (!socket || !isConnected || isBusy) {
        return;
      }
      setError(null);
      setIsBusy(true);
      try {
        await new Promise<void>((resolve, reject) => {
          socket.emit(
            SOCKET_EVENTS.REMATCH_REQUEST,
            { roomId, action },
            (response: SocketAck<RematchUpdatedPayload>) => {
              if (!response?.ok) {
                reject(
                  new Error(
                    response?.error?.message ??
                      'Unable to process rematch action.',
                  ),
                );
                return;
              }
              setRematch(response.data);
              resolve();
            },
          );
        });
      } catch (err) {
        setError(getErrorMessage(err, 'Unable to process rematch action.'));
      } finally {
        setIsBusy(false);
      }
    },
    [isBusy, isConnected, roomId, socket],
  );

  return {
    rematch,
    isBusy,
    error,
    requestRematch: () => sendRematchAction('request'),
    acceptRematch: () => sendRematchAction('accept'),
    declineRematch: () => sendRematchAction('decline'),
  };
}

export interface UseResultsReturnOptions {
  readonly socket: TypedClientSocket | null;
  readonly roomId: string;
  readonly isConnected: boolean;
  readonly recoveredReturn?: ResultsReturnUpdatedPayload | null;
}

export function useResultsReturn({
  socket,
  roomId,
  isConnected,
  recoveredReturn = null,
}: UseResultsReturnOptions) {
  const [resultsReturn, setResultsReturn] =
    useState<ResultsReturnUpdatedPayload | null>(recoveredReturn);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setResultsReturn(null);
    setError(null);
  }, [roomId]);

  useEffect(() => {
    if (recoveredReturn !== undefined) {
      setResultsReturn(recoveredReturn);
    }
  }, [recoveredReturn]);

  useEffect(() => {
    if (!socket) {
      return;
    }

    const handleReturnUpdated = (raw: unknown) => {
      const parsed = resultsReturnUpdatedPayloadSchema.safeParse(raw);
      if (!parsed.success || parsed.data.roomId !== roomId) {
        return;
      }
      setResultsReturn(parsed.data);
      setError(null);
    };

    socket.on(SOCKET_EVENTS.RESULTS_RETURN_UPDATED, handleReturnUpdated);
    return () => {
      socket.off(SOCKET_EVENTS.RESULTS_RETURN_UPDATED, handleReturnUpdated);
    };
  }, [roomId, socket]);

  const requestReturnToLobby = useCallback(async (): Promise<void> => {
    if (!socket || !isConnected || isBusy) {
      return;
    }
    setError(null);
    setIsBusy(true);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.emit(
          SOCKET_EVENTS.RESULTS_RETURN_LOBBY,
          { roomId },
          (response: SocketAck<ResultsReturnUpdatedPayload>) => {
            if (!response?.ok) {
              reject(
                new Error(
                  response?.error?.message ??
                    'Unable to return to lobby right now.',
                ),
              );
              return;
            }
            setResultsReturn(response.data);
            resolve();
          },
        );
      });
    } catch (err) {
      setError(getErrorMessage(err, 'Unable to return to lobby right now.'));
    } finally {
      setIsBusy(false);
    }
  }, [isBusy, isConnected, roomId, socket]);

  return {
    resultsReturn,
    isBusy,
    error,
    requestReturnToLobby,
  };
}
