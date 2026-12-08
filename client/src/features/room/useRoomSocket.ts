import {
  SOCKET_EVENTS,
  chatMessagePayloadSchema,
  gameCountdownPayloadSchema,
  gameStartPayloadSchema,
  gameStartedPayloadSchema,
  playerUpdatedPayloadSchema,
  presetMessagePayloadSchema,
  reactionReceivedPayloadSchema,
  roomClosedPayloadSchema,
  roomHostTransferAcceptedPayloadSchema,
  roomHostTransferCancelledPayloadSchema,
  roomHostTransferDeclinedPayloadSchema,
  roomHostTransferExpiredPayloadSchema,
  roomHostTransferRequestedPayloadSchema,
  roomJoinApprovedPayloadSchema,
  roomJoinExpiredPayloadSchema,
  roomJoinRejectedPayloadSchema,
  roomJoinRequestedPayloadSchema,
  roomKickedPayloadSchema,
  roomUpdatedPayloadSchema,
  sessionReplacedPayloadSchema,
  type ClientToServerEvents,
  type GameCountdownPayload,
  type GameStartedPayload,
  type GuestIdentity,
  type LobbyChatMessage,
  type PendingHostTransfer,
  type PendingJoinRequest,
  type PlayerState,
  type PresetMessagePayload,
  type ReactionReceivedPayload,
  type RoomState,
  type ServerToClientEvents,
  type SocketAck,
} from '@draw-battle/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { fetchCurrentRoom, fetchLobbyChat } from '../../services/api';
import { createClientSocket } from '../../socket/socket';

export type SocketConnectionState =
  'disconnected' | 'connecting' | 'connected' | 'error';

export type RoomTransientNotice =
  | { type: 'room_closed'; roomId: string; reason: 'empty' | 'inactive' }
  | { type: 'kicked'; roomId: string }
  | { type: 'host_transfer_accepted'; roomId: string; toGuestId: string }
  | { type: 'host_transfer_declined'; roomId: string }
  | { type: 'host_transfer_cancelled'; roomId: string }
  | { type: 'host_transfer_expired'; roomId: string }
  | { type: 'session_replaced' };

export type OutgoingJoinOutcome =
  | {
      status: 'REJECTED';
      requestId: string;
      roomId: string;
      cooldownUntil: string;
    }
  | { status: 'EXPIRED'; requestId: string; roomId: string };

export type TypedClientSocket = Socket<
  ServerToClientEvents,
  ClientToServerEvents
>;

export interface UseRoomSocketOptions {
  guest: GuestIdentity | null;
  initialRoom?: RoomState | null;
  createSocket?: () => TypedClientSocket;
  loadCurrentRoom?: () => Promise<RoomState | null>;
  onReconnectRoomSynced?: (roomId: string) => void;
  onSessionReplaced?: (reason: 'duplicate_tab') => void;
}

export interface UseRoomSocketResult {
  room: RoomState | null;
  setRoom: (room: RoomState | null) => void;
  connectionState: SocketConnectionState;
  socketError: string | null;
  replaced: boolean;
  pendingJoinRequests: PendingJoinRequest[];
  removePendingJoinRequest: (requestId: string) => void;
  outgoingJoinOutcome: OutgoingJoinOutcome | null;
  clearOutgoingJoinOutcome: () => void;
  pendingHostTransfer: PendingHostTransfer | null;
  chatMessages: LobbyChatMessage[];
  presetMessages: PresetMessagePayload[];
  reactions: ReactionReceivedPayload[];
  isLoadingChat: boolean;
  socket: TypedClientSocket | null;
  countdown: GameCountdownPayload | null;
  activeRound: GameStartedPayload | null;
  startMatch: (roomId: string) => Promise<void>;
  notice: RoomTransientNotice | null;
  clearNotice: () => void;
}

export interface BindRoomSocketHandlers {
  onConnectionState: (state: SocketConnectionState) => void;
  onSocketError: (message: string | null) => void;
  onRoomChange: (room: RoomState | null) => void;
  onJoinRequested: (request: PendingJoinRequest) => void;
  onJoinApproved: (requestId: string, room: RoomState) => void;
  onJoinRejected: (outcome: OutgoingJoinOutcome) => void;
  onJoinExpired: (outcome: OutgoingJoinOutcome) => void;
  onHostTransferRequested: (transfer: PendingHostTransfer) => void;
  onHostTransferAccepted: (
    room: RoomState,
    notice: RoomTransientNotice,
  ) => void;
  onHostTransferNotice: (notice: RoomTransientNotice) => void;
  onRoomClosed: (notice: RoomTransientNotice) => void;
  onRoomKicked: (notice: RoomTransientNotice) => void;
  onPlayerUpdated?: (player: PlayerState) => void;
  onGameCountdown?: (countdown: GameCountdownPayload) => void;
  onGameStarted?: (started: GameStartedPayload) => void;
  onChatMessage?: (message: LobbyChatMessage) => void;
  onPresetMessage?: (message: PresetMessagePayload) => void;
  onReactionReceived?: (reaction: ReactionReceivedPayload) => void;
  onReconnectRoomSynced?: (roomId: string) => void;
  onSessionReplaced?: (reason: 'duplicate_tab') => void;
  loadCurrentRoom: () => Promise<RoomState | null>;
}

/**
 * Applies a single PlayerState update to the matching player inside RoomState,
 * preserving all other players and room properties and safely ignoring missing players.
 */
export function applyPlayerUpdatedToRoom(
  room: RoomState | null,
  player: PlayerState,
): RoomState | null {
  if (!room) {
    return room;
  }
  const index = room.players.findIndex(
    (existing) => existing.guestId === player.guestId,
  );
  if (index === -1) {
    return room;
  }
  return {
    ...room,
    players: room.players.map((existing, i) =>
      i === index ? player : existing,
    ),
  };
}

/**
 * Attaches typed Socket.IO room listeners to a single client socket,
 * synchronizes room state on reconnect, and returns a cleanup function.
 */
export function bindRoomSocket(
  socket: TypedClientSocket,
  handlers: BindRoomSocketHandlers,
): () => void {
  let cancelled = false;
  let replaced = false;
  let hasConnectedOnce = false;
  let reconnectEpoch = 0;

  handlers.onConnectionState('connecting');
  handlers.onSocketError(null);

  const handleConnect = () => {
    if (cancelled || replaced) {
      return;
    }
    handlers.onConnectionState('connected');
    handlers.onSocketError(null);

    if (hasConnectedOnce) {
      const currentEpoch = ++reconnectEpoch;
      void handlers
        .loadCurrentRoom()
        .then((latestRoom) => {
          if (!cancelled && !replaced && currentEpoch === reconnectEpoch) {
            handlers.onRoomChange(latestRoom);
            if (latestRoom) {
              handlers.onReconnectRoomSynced?.(latestRoom.id);
            }
          }
        })
        .catch(() => {
          // Keep existing state if reconnect sync fails transiently.
        });
    }
    hasConnectedOnce = true;
  };

  const handleDisconnect = () => {
    if (!cancelled && !replaced) {
      handlers.onConnectionState('disconnected');
    }
  };

  const handleConnectError = (error: Error) => {
    if (!cancelled && !replaced) {
      handlers.onConnectionState('error');
      handlers.onSocketError(error.message || 'Socket connection failed.');
    }
  };

  const handleSessionReplaced = (raw: unknown) => {
    const parsed = sessionReplacedPayloadSchema.safeParse(raw);
    if (!parsed.success || cancelled || replaced) {
      return;
    }
    replaced = true;
    reconnectEpoch++;
    if (socket.io) {
      socket.io.reconnection(false);
      if (socket.io.opts) {
        socket.io.opts.reconnection = false;
      }
    }
    socket.disconnect();
    handlers.onConnectionState('disconnected');
    handlers.onSocketError('This session is now active in another tab.');
    handlers.onSessionReplaced?.(parsed.data.reason);
  };

  const handleRoomStateEvent = (raw: unknown) => {
    const parsed = roomUpdatedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onRoomChange(parsed.data.room);
    }
  };

  const handleRoomClosed = (raw: unknown) => {
    const parsed = roomClosedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onRoomClosed({
        type: 'room_closed',
        roomId: parsed.data.roomId,
        reason: parsed.data.reason,
      });
    }
  };

  const handleRoomKicked = (raw: unknown) => {
    const parsed = roomKickedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onRoomKicked({
        type: 'kicked',
        roomId: parsed.data.roomId,
      });
    }
  };

  const handleJoinRequested = (raw: unknown) => {
    const parsed = roomJoinRequestedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onJoinRequested(parsed.data.joinRequest);
    }
  };

  const handleJoinApproved = (raw: unknown) => {
    const parsed = roomJoinApprovedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onJoinApproved(
        parsed.data.joinRequest.requestId,
        parsed.data.room,
      );
    }
  };

  const handleJoinRejected = (raw: unknown) => {
    const parsed = roomJoinRejectedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onJoinRejected({
        status: 'REJECTED',
        requestId: parsed.data.joinRequest.requestId,
        roomId: parsed.data.joinRequest.roomId,
        cooldownUntil: parsed.data.cooldownUntil,
      });
    }
  };

  const handleJoinExpired = (raw: unknown) => {
    const parsed = roomJoinExpiredPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onJoinExpired({
        status: 'EXPIRED',
        requestId: parsed.data.joinRequest.requestId,
        roomId: parsed.data.joinRequest.roomId,
      });
    }
  };

  const handleHostTransferRequested = (raw: unknown) => {
    const parsed = roomHostTransferRequestedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onHostTransferRequested(parsed.data.hostTransfer);
    }
  };

  const handleHostTransferAccepted = (raw: unknown) => {
    const parsed = roomHostTransferAcceptedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onHostTransferAccepted(parsed.data.room, {
        type: 'host_transfer_accepted',
        roomId: parsed.data.hostTransfer.roomId,
        toGuestId: parsed.data.hostTransfer.toGuestId,
      });
    }
  };

  const handleHostTransferDeclined = (raw: unknown) => {
    const parsed = roomHostTransferDeclinedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onHostTransferNotice({
        type: 'host_transfer_declined',
        roomId: parsed.data.hostTransfer.roomId,
      });
    }
  };

  const handleHostTransferCancelled = (raw: unknown) => {
    const parsed = roomHostTransferCancelledPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onHostTransferNotice({
        type: 'host_transfer_cancelled',
        roomId: parsed.data.hostTransfer.roomId,
      });
    }
  };

  const handleHostTransferExpired = (raw: unknown) => {
    const parsed = roomHostTransferExpiredPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onHostTransferNotice({
        type: 'host_transfer_expired',
        roomId: parsed.data.hostTransfer.roomId,
      });
    }
  };

  const handleGameCountdown = (raw: unknown) => {
    const parsed = gameCountdownPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onGameCountdown?.(parsed.data);
    }
  };

  const handleGameStarted = (raw: unknown) => {
    const parsed = gameStartedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onGameStarted?.(parsed.data);
    }
  };

  const handleChatMessage = (raw: unknown) => {
    const parsed = chatMessagePayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onChatMessage?.(parsed.data.message);
    }
  };

  const handlePlayerUpdated = (raw: unknown) => {
    const parsed = playerUpdatedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onPlayerUpdated?.(parsed.data.player);
    }
  };

  const handlePresetMessage = (raw: unknown) => {
    const parsed = presetMessagePayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onPresetMessage?.(parsed.data);
    }
  };

  const handleReactionReceived = (raw: unknown) => {
    const parsed = reactionReceivedPayloadSchema.safeParse(raw);
    if (parsed.success && !cancelled) {
      handlers.onReactionReceived?.(parsed.data);
    }
  };

  socket.on('connect', handleConnect);
  socket.on('disconnect', handleDisconnect);
  socket.on('connect_error', handleConnectError);
  socket.on(SOCKET_EVENTS.ROOM_CREATED, handleRoomStateEvent);
  socket.on(SOCKET_EVENTS.ROOM_JOINED, handleRoomStateEvent);
  socket.on(SOCKET_EVENTS.ROOM_UPDATED, handleRoomStateEvent);
  socket.on(SOCKET_EVENTS.ROOM_CLOSED, handleRoomClosed);
  socket.on(SOCKET_EVENTS.ROOM_KICKED, handleRoomKicked);
  socket.on(SOCKET_EVENTS.ROOM_JOIN_REQUESTED, handleJoinRequested);
  socket.on(SOCKET_EVENTS.ROOM_JOIN_APPROVED, handleJoinApproved);
  socket.on(SOCKET_EVENTS.ROOM_JOIN_REJECTED, handleJoinRejected);
  socket.on(SOCKET_EVENTS.ROOM_JOIN_EXPIRED, handleJoinExpired);
  socket.on(
    SOCKET_EVENTS.ROOM_HOST_TRANSFER_REQUESTED,
    handleHostTransferRequested,
  );
  socket.on(
    SOCKET_EVENTS.ROOM_HOST_TRANSFER_ACCEPTED,
    handleHostTransferAccepted,
  );
  socket.on(
    SOCKET_EVENTS.ROOM_HOST_TRANSFER_DECLINED,
    handleHostTransferDeclined,
  );
  socket.on(
    SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
    handleHostTransferCancelled,
  );
  socket.on(
    SOCKET_EVENTS.ROOM_HOST_TRANSFER_EXPIRED,
    handleHostTransferExpired,
  );
  socket.on(SOCKET_EVENTS.PLAYER_UPDATED, handlePlayerUpdated);
  socket.on(SOCKET_EVENTS.GAME_COUNTDOWN, handleGameCountdown);
  socket.on(SOCKET_EVENTS.GAME_STARTED, handleGameStarted);
  socket.on(SOCKET_EVENTS.CHAT_MESSAGE, handleChatMessage);
  socket.on(SOCKET_EVENTS.PRESET_MESSAGE, handlePresetMessage);
  socket.on(SOCKET_EVENTS.REACTION_RECEIVED, handleReactionReceived);
  socket.on(SOCKET_EVENTS.SESSION_REPLACED, handleSessionReplaced);

  socket.connect();

  return () => {
    cancelled = true;
    reconnectEpoch++;
    socket.off('connect', handleConnect);
    socket.off('disconnect', handleDisconnect);
    socket.off('connect_error', handleConnectError);
    socket.off(SOCKET_EVENTS.ROOM_CREATED, handleRoomStateEvent);
    socket.off(SOCKET_EVENTS.ROOM_JOINED, handleRoomStateEvent);
    socket.off(SOCKET_EVENTS.ROOM_UPDATED, handleRoomStateEvent);
    socket.off(SOCKET_EVENTS.ROOM_CLOSED, handleRoomClosed);
    socket.off(SOCKET_EVENTS.ROOM_KICKED, handleRoomKicked);
    socket.off(SOCKET_EVENTS.ROOM_JOIN_REQUESTED, handleJoinRequested);
    socket.off(SOCKET_EVENTS.ROOM_JOIN_APPROVED, handleJoinApproved);
    socket.off(SOCKET_EVENTS.ROOM_JOIN_REJECTED, handleJoinRejected);
    socket.off(SOCKET_EVENTS.ROOM_JOIN_EXPIRED, handleJoinExpired);
    socket.off(
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_REQUESTED,
      handleHostTransferRequested,
    );
    socket.off(
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_ACCEPTED,
      handleHostTransferAccepted,
    );
    socket.off(
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_DECLINED,
      handleHostTransferDeclined,
    );
    socket.off(
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_CANCELLED,
      handleHostTransferCancelled,
    );
    socket.off(
      SOCKET_EVENTS.ROOM_HOST_TRANSFER_EXPIRED,
      handleHostTransferExpired,
    );
    socket.off(SOCKET_EVENTS.PLAYER_UPDATED, handlePlayerUpdated);
    socket.off(SOCKET_EVENTS.GAME_COUNTDOWN, handleGameCountdown);
    socket.off(SOCKET_EVENTS.GAME_STARTED, handleGameStarted);
    socket.off(SOCKET_EVENTS.CHAT_MESSAGE, handleChatMessage);
    socket.off(SOCKET_EVENTS.PRESET_MESSAGE, handlePresetMessage);
    socket.off(SOCKET_EVENTS.REACTION_RECEIVED, handleReactionReceived);
    socket.off(SOCKET_EVENTS.SESSION_REPLACED, handleSessionReplaced);
    socket.disconnect();
  };
}

/**
 * Manages the authenticated guest's Socket.IO lifecycle and synchronizes
 * authoritative room state separately from transient join/transfer/room notices.
 */
export function useRoomSocket(
  options: UseRoomSocketOptions,
): UseRoomSocketResult {
  const {
    guest,
    initialRoom = null,
    createSocket = createClientSocket,
    loadCurrentRoom = fetchCurrentRoom,
    onReconnectRoomSynced,
    onSessionReplaced,
  } = options;

  const [room, setRoom] = useState<RoomState | null>(initialRoom);
  const [connectionState, setConnectionState] = useState<SocketConnectionState>(
    guest ? 'connecting' : 'disconnected',
  );
  const [socketError, setSocketError] = useState<string | null>(null);
  const [replaced, setReplaced] = useState(false);
  const [pendingJoinRequests, setPendingJoinRequests] = useState<
    PendingJoinRequest[]
  >([]);
  const [outgoingJoinOutcome, setOutgoingJoinOutcome] =
    useState<OutgoingJoinOutcome | null>(null);
  const [pendingHostTransfer, setPendingHostTransfer] =
    useState<PendingHostTransfer | null>(null);
  const [chatMessages, setChatMessages] = useState<LobbyChatMessage[]>([]);
  const [presetMessages, setPresetMessages] = useState<PresetMessagePayload[]>(
    [],
  );
  const [reactions, setReactions] = useState<ReactionReceivedPayload[]>([]);
  const [isLoadingChat, setIsLoadingChat] = useState(false);
  const [socketState, setSocketState] = useState<TypedClientSocket | null>(
    null,
  );
  const [countdown, setCountdown] = useState<GameCountdownPayload | null>(null);
  const [activeRound, setActiveRound] = useState<GameStartedPayload | null>(
    null,
  );
  const [notice, setNotice] = useState<RoomTransientNotice | null>(null);
  const socketRef = useRef<TypedClientSocket | null>(null);

  const guestId = guest?.guestId ?? null;
  const activeRoomId = room?.id ?? null;
  const activeRoomIdRef = useRef<string | null>(activeRoomId);
  activeRoomIdRef.current = activeRoomId;
  const sessionReplacedRef = useRef(false);
  const onReconnectRoomSyncedRef = useRef(onReconnectRoomSynced);
  onReconnectRoomSyncedRef.current = onReconnectRoomSynced;
  const onSessionReplacedRef = useRef(onSessionReplaced);
  onSessionReplacedRef.current = onSessionReplaced;

  useEffect(() => {
    setRoom(initialRoom);
  }, [initialRoom]);

  useEffect(() => {
    if (!guestId || !activeRoomId) {
      setChatMessages([]);
      setIsLoadingChat(false);
      return;
    }

    let cancelled = false;
    setIsLoadingChat(true);

    void fetchLobbyChat(activeRoomId)
      .then((messages) => {
        if (!cancelled) {
          setChatMessages(messages);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setChatMessages([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingChat(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [guestId, activeRoomId]);

  const removePendingJoinRequest = useCallback((requestId: string) => {
    setPendingJoinRequests((prev) =>
      prev.filter((item) => item.requestId !== requestId),
    );
  }, []);

  const clearOutgoingJoinOutcome = useCallback(() => {
    setOutgoingJoinOutcome(null);
  }, []);

  const clearNotice = useCallback(() => {
    setNotice((prev) => (prev?.type === 'session_replaced' ? prev : null));
  }, []);

  const startMatch = useCallback((roomId: string): Promise<void> => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      return Promise.reject(
        new Error('Socket is not connected; unable to start match.'),
      );
    }
    const payload = gameStartPayloadSchema.parse({ roomId });
    return new Promise<void>((resolve, reject) => {
      socket.emit(
        SOCKET_EVENTS.GAME_START,
        payload,
        (response: SocketAck<void>) => {
          if (!response || typeof response.ok !== 'boolean') {
            reject(new Error('Malformed game:start acknowledgement.'));
            return;
          }
          if (!response.ok) {
            reject(
              new Error(
                response.error?.message ?? 'Unable to start the match.',
              ),
            );
            return;
          }
          resolve();
        },
      );
    });
  }, []);

  useEffect(() => {
    if (!guestId) {
      sessionReplacedRef.current = false;
      setReplaced(false);
      setConnectionState('disconnected');
      setSocketError(null);
      setPendingJoinRequests([]);
      setPendingHostTransfer(null);
      setOutgoingJoinOutcome(null);
      setChatMessages([]);
      setPresetMessages([]);
      setReactions([]);
      setSocketState(null);
      setCountdown(null);
      setActiveRound(null);
      setNotice(null);
      return;
    }

    if (sessionReplacedRef.current) {
      return;
    }

    const socket = createSocket();
    socketRef.current = socket;
    setSocketState(socket);

    const unbind = bindRoomSocket(socket, {
      onConnectionState: setConnectionState,
      onSocketError: setSocketError,
      onRoomChange: (nextRoom) => {
        setRoom(nextRoom);
        if (!nextRoom || nextRoom.status === 'LOBBY') {
          setCountdown(null);
          setActiveRound(null);
        }
      },
      onGameCountdown: (nextCountdown) => {
        if (nextCountdown.roomId !== activeRoomIdRef.current) {
          return;
        }
        setCountdown(nextCountdown.cancelled ? null : nextCountdown);
      },
      onGameStarted: (started) => {
        if (started.roomId !== activeRoomIdRef.current) {
          return;
        }
        setCountdown(null);
        setActiveRound(started);
      },
      onPlayerUpdated: (player) => {
        setRoom((prev) => applyPlayerUpdatedToRoom(prev, player));
      },
      onJoinRequested: (next) => {
        setPendingJoinRequests((prev) => {
          const withoutDuplicate = prev.filter(
            (item) => item.requestId !== next.requestId,
          );
          return [...withoutDuplicate, next];
        });
      },
      onJoinApproved: (requestId, nextRoom) => {
        setRoom(nextRoom);
        setOutgoingJoinOutcome(null);
        setPendingJoinRequests((prev) =>
          prev.filter((item) => item.requestId !== requestId),
        );
      },
      onJoinRejected: setOutgoingJoinOutcome,
      onJoinExpired: (outcome) => {
        setOutgoingJoinOutcome(outcome);
        setPendingJoinRequests((prev) =>
          prev.filter((item) => item.requestId !== outcome.requestId),
        );
      },
      onHostTransferRequested: setPendingHostTransfer,
      onHostTransferAccepted: (nextRoom, nextNotice) => {
        setPendingHostTransfer(null);
        setRoom(nextRoom);
        setNotice(nextNotice);
      },
      onHostTransferNotice: (nextNotice) => {
        setPendingHostTransfer(null);
        setNotice(nextNotice);
      },
      onRoomClosed: (nextNotice) => {
        setRoom(null);
        setPendingJoinRequests([]);
        setPendingHostTransfer(null);
        setChatMessages([]);
        setPresetMessages([]);
        setReactions([]);
        setNotice(nextNotice);
      },
      onRoomKicked: (nextNotice) => {
        setRoom(null);
        setPendingJoinRequests([]);
        setPendingHostTransfer(null);
        setChatMessages([]);
        setPresetMessages([]);
        setReactions([]);
        setNotice(nextNotice);
      },
      onChatMessage: (message) => {
        if (message.roomId !== activeRoomIdRef.current) {
          return;
        }
        setChatMessages((prev) => {
          if (prev.some((m) => m.id === message.id)) {
            return prev;
          }
          return [...prev, message];
        });
      },
      onPresetMessage: (preset) => {
        if (preset.roomId !== activeRoomIdRef.current) {
          return;
        }
        setPresetMessages((prev) => {
          if (prev.some((m) => m.id === preset.id)) {
            return prev;
          }
          return [...prev, preset].slice(-50);
        });
      },
      onReactionReceived: (reaction) => {
        if (reaction.roomId !== activeRoomIdRef.current) {
          return;
        }
        setReactions((prev) => {
          const isDuplicate = reaction.id
            ? prev.some((r) => r.id === reaction.id)
            : prev.some(
                (r) =>
                  r.fromGuestId === reaction.fromGuestId &&
                  r.emoji === reaction.emoji &&
                  r.sentAt === reaction.sentAt,
              );
          if (isDuplicate) {
            return prev;
          }
          return [...prev, reaction].slice(-50);
        });
      },
      onReconnectRoomSynced: (roomId) => {
        void fetchLobbyChat(roomId)
          .then((messages) => {
            if (activeRoomIdRef.current !== roomId) {
              return;
            }
            setChatMessages((prev) => {
              const seen = new Set(prev.map((m) => m.id));
              const merged = [...prev];
              for (const msg of messages) {
                if (!seen.has(msg.id)) {
                  seen.add(msg.id);
                  merged.push(msg);
                }
              }
              return merged;
            });
          })
          .catch(() => {
            // Keep existing messages if reconnect chat backfill fails transiently.
          });
        onReconnectRoomSyncedRef.current?.(roomId);
      },
      onSessionReplaced: (reason) => {
        if (sessionReplacedRef.current) {
          return;
        }
        sessionReplacedRef.current = true;
        setReplaced(true);
        setNotice({ type: 'session_replaced' });
        onSessionReplacedRef.current?.(reason);
      },
      loadCurrentRoom,
    });
    return () => {
      unbind();
      if (socketRef.current === socket) {
        socketRef.current = null;
      }
      setSocketState((prev) => (prev === socket ? null : prev));
    };
  }, [guestId, createSocket, loadCurrentRoom]);

  return {
    room,
    setRoom,
    connectionState,
    socketError,
    replaced,
    pendingJoinRequests,
    removePendingJoinRequest,
    outgoingJoinOutcome,
    clearOutgoingJoinOutcome,
    pendingHostTransfer,
    chatMessages,
    presetMessages,
    reactions,
    isLoadingChat,
    socket: socketState,
    countdown,
    activeRound,
    startMatch,
    notice,
    clearNotice,
  };
}
