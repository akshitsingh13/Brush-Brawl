import {
  SOCKET_EVENTS,
  type DrawingOperation,
  type DrawingSyncPayload,
  type DrawingSyncResponse,
  type RoundEndedPayload,
  type RoundSubmittedPayload,
  type SocketAck,
} from '@draw-battle/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchMatchRecovery } from '../../../services/api';
import type { DrawingEngine } from '../canvas/DrawingEngine';
import { DraftOutboxStore } from '../sync/draftOutboxStore';
import {
  DrawingRecoveryCoordinator,
  type DrawingRecoveryResult,
  type DrawingRecoveryScope,
  type DrawingRecoveryState,
  type DrawingRecoveryTransport,
} from '../sync/DrawingRecoveryCoordinator';
import {
  DrawingSyncController,
  type DrawingSyncSocket,
  type DrawingSyncState,
} from '../sync/DrawingSyncController';

export const INITIAL_DRAWING_RECOVERY_STATE: DrawingRecoveryState = {
  status: 'idle',
  scope: null,
  isInteractionAllowed: false,
  pendingCount: 0,
  lastSequence: -1,
  error: null,
  retryable: false,
  storageWarning: null,
  draftRecoveryStatus: null,
};

export interface UseDrawingSyncOptions {
  socket: DrawingSyncSocket | null;
  engine: DrawingEngine | null;
  guestId?: string | null;
  roomId: string | null;
  roundId: string | null;
  controller?: DrawingSyncController;
  recoveryCoordinator?: DrawingRecoveryCoordinator;
  draftStore?: DraftOutboxStore;
  recoveryTransport?: DrawingRecoveryTransport;
  reconcileSubmission?: (
    roomId: string,
    roundId: string,
  ) => Promise<RoundSubmittedPayload | null>;
}

export interface UseDrawingSyncResult extends DrawingSyncState {
  readonly recovery: DrawingRecoveryState;
  readonly isInteractionAllowed: boolean;
  readonly submissionConfirmed: boolean;
  readonly replaced: boolean;
  flush: () => boolean;
  markLocked: () => void;
  submitDrawing: (params?: {
    isBlank?: boolean;
    operations?: DrawingOperation[];
  }) => Promise<RoundSubmittedPayload>;
  recover: () => Promise<DrawingRecoveryResult>;
  handleReconnectRoomSynced: (
    syncedRoomId: string,
  ) => Promise<DrawingRecoveryResult | null>;
  handleSessionReplaced: () => void;
  retryPendingCleanup: () => Promise<boolean>;
  getController: () => DrawingSyncController;
  getRecoveryCoordinator: () => DrawingRecoveryCoordinator | null;
}

export interface DrawingSyncLifecycleParams {
  controller: DrawingSyncController;
  isInternallyOwned: boolean;
  onState: (state: DrawingSyncState) => void;
  engine: DrawingEngine | null;
  recoveryCoordinator?: DrawingRecoveryCoordinator | null;
  isCoordinatorInternallyOwned?: boolean;
  onRecoveryState?: (state: DrawingRecoveryState) => void;
}

export interface DrawingRecoveryBridge {
  recover: () => Promise<DrawingRecoveryResult>;
  handleReconnectRoomSynced: (
    syncedRoomId: string,
  ) => Promise<DrawingRecoveryResult | null>;
  handleSessionReplaced: () => void;
  retryPendingCleanup: () => Promise<boolean>;
  isReplaced: () => boolean;
}

/**
 * Adapts a Socket.IO client getter into a DrawingRecoveryTransport without
 * binding the coordinator directly to Socket.IO.
 */
export function createSocketDrawingRecoveryTransport(
  getSocket: () => DrawingSyncSocket | null,
): DrawingRecoveryTransport {
  return {
    isConnected: () => Boolean(getSocket()?.connected),
    syncDrawing: (payload: DrawingSyncPayload) =>
      new Promise<DrawingSyncResponse>((resolve, reject) => {
        const socket = getSocket();
        if (!socket || !socket.connected) {
          reject(
            new Error(
              'Socket is disconnected; cannot synchronize drawing state.',
            ),
          );
          return;
        }
        socket.emit(
          SOCKET_EVENTS.DRAWING_SYNC,
          payload,
          (response: SocketAck<DrawingSyncResponse>) => {
            if (
              !response ||
              typeof response !== 'object' ||
              typeof response.ok !== 'boolean'
            ) {
              reject(new Error('Malformed drawing:sync acknowledgement.'));
              return;
            }
            if (!response.ok) {
              reject(
                new Error(
                  response.error?.message ?? 'Drawing synchronization failed.',
                ),
              );
              return;
            }
            resolve(response.data);
          },
        );
      }),
  };
}

/**
 * Framework-independent bridge connecting room reconnect/session-replaced events
 * to DrawingRecoveryCoordinator and DrawingSyncController with scope and
 * duplicate-replacement guards.
 */
export function createDrawingRecoveryBridge(params: {
  getScope: () => DrawingRecoveryScope | null;
  getCoordinator: () => DrawingRecoveryCoordinator | null;
  getController: () => DrawingSyncController;
  onReplacedChange?: (replaced: boolean) => void;
}): DrawingRecoveryBridge {
  let replaced = false;

  const recover = (): Promise<DrawingRecoveryResult> => {
    if (replaced) {
      return Promise.resolve({
        ok: false,
        reason: 'session_replaced',
        message: 'This session is now active in another tab.',
        retryable: false,
      });
    }
    const scope = params.getScope();
    if (!scope) {
      return Promise.resolve({
        ok: false,
        reason: 'missing_scope',
        message: 'Cannot recover drawing state without guest, room, and round.',
        retryable: false,
      });
    }
    const coordinator = params.getCoordinator();
    if (!coordinator) {
      return Promise.resolve({
        ok: false,
        reason: 'unavailable',
        message: 'DrawingRecoveryCoordinator is not initialized.',
        retryable: false,
      });
    }
    return coordinator.recover(scope);
  };

  const handleReconnectRoomSynced = (
    syncedRoomId: string,
  ): Promise<DrawingRecoveryResult | null> => {
    if (replaced) {
      return Promise.resolve(null);
    }
    const scope = params.getScope();
    if (!scope || scope.roomId !== syncedRoomId) {
      return Promise.resolve(null);
    }
    return recover();
  };

  const handleSessionReplaced = (): void => {
    if (replaced) {
      return;
    }
    replaced = true;
    params.onReplacedChange?.(true);
    const coordinator = params.getCoordinator();
    if (coordinator) {
      coordinator.handleSessionReplaced();
    } else {
      params.getController().stop();
    }
  };

  const retryPendingCleanup = (): Promise<boolean> => {
    if (replaced) {
      return Promise.resolve(false);
    }
    const coordinator = params.getCoordinator();
    if (!coordinator) {
      return Promise.resolve(false);
    }
    return coordinator.retryPendingCleanup();
  };

  return {
    recover,
    handleReconnectRoomSynced,
    handleSessionReplaced,
    retryPendingCleanup,
    isReplaced: () => replaced,
  };
}

/**
 * Attaches state and engine subscriptions to a DrawingSyncController (and
 * optionally a DrawingRecoveryCoordinator) and returns a cleanup callback that
 * respects resource ownership:
 * - Always unsubscribes state listeners and detaches the engine listener.
 * - Calls stop() only when the controller is internally owned.
 * - Calls destroy() only when the coordinator is internally owned.
 */
export function bindDrawingSyncLifecycle(
  params: DrawingSyncLifecycleParams,
): () => void {
  if (params.isInternallyOwned) {
    params.controller.resume();
  }
  const unsubscribeState = params.controller.subscribeState(params.onState);
  const detachEngine = params.engine
    ? params.controller.attachEngine(params.engine)
    : null;
  const unsubscribeRecovery =
    params.recoveryCoordinator && params.onRecoveryState
      ? params.recoveryCoordinator.subscribeState(params.onRecoveryState)
      : null;

  return () => {
    unsubscribeState();
    detachEngine?.();
    unsubscribeRecovery?.();
    if (params.isInternallyOwned) {
      params.controller.stop();
    }
    if (params.isCoordinatorInternallyOwned) {
      params.recoveryCoordinator?.destroy();
    }
  };
}

/**
 * Connects a DrawingEngine instance to a DrawingSyncController and
 * DrawingRecoveryCoordinator.
 *
 * Ownership semantics:
 * - When `controller` is omitted, an internally owned controller is created for
 *   this hook instance and stopped on unmount; its in-memory outbox is not
 *   guaranteed to survive component unmount/remount.
 * - When `controller` or `recoveryCoordinator` is supplied externally, hook
 *   cleanup unsubscribes its listeners and detaches the engine without stopping
 *   or destroying externally owned resources.
 */
export function bindRoundSubmissionListeners(params: {
  socket: DrawingSyncSocket;
  controller: DrawingSyncController;
  engine: DrawingEngine | null;
  guestId?: string | null;
  roomId: string;
  roundId: string;
}): () => void {
  const { socket, controller, engine, guestId, roomId, roundId } = params;
  if (!socket.on || !socket.off) {
    return () => {};
  }

  const handleRoundSubmitted = (payload: RoundSubmittedPayload) => {
    if (payload.roomId !== roomId || payload.roundId !== roundId) {
      return;
    }
    if (guestId && payload.guestId === guestId) {
      controller.confirmSubmission(payload, engine);
    }
  };

  const handleRoundEnded = (payload: RoundEndedPayload) => {
    if (payload.roomId !== roomId || payload.roundId !== roundId) {
      return;
    }
    const wasAlreadyLocked = controller.getState().status === 'locked';
    engine?.setReadOnly(true);
    controller.markLocked();
    if (payload.reason === 'timer_expired' && !wasAlreadyLocked) {
      void controller.submitRound({ engine }).catch(() => undefined);
    }
  };

  socket.on(SOCKET_EVENTS.ROUND_SUBMITTED, handleRoundSubmitted);
  socket.on(SOCKET_EVENTS.ROUND_ENDED, handleRoundEnded);
  return () => {
    socket.off?.(SOCKET_EVENTS.ROUND_SUBMITTED, handleRoundSubmitted);
    socket.off?.(SOCKET_EVENTS.ROUND_ENDED, handleRoundEnded);
  };
}

export function useDrawingSync(
  options: UseDrawingSyncOptions,
): UseDrawingSyncResult {
  const {
    socket,
    engine,
    guestId = null,
    roomId,
    roundId,
    controller: externalController,
    recoveryCoordinator: externalCoordinator,
    draftStore: externalDraftStore,
    recoveryTransport: externalTransport,
  } = options;

  const controllerRef = useRef<DrawingSyncController | null>(
    externalController ?? null,
  );
  if (!externalController && !controllerRef.current) {
    controllerRef.current = new DrawingSyncController({
      socket,
      roomId,
      roundId,
    });
  }
  const isInternallyOwned = !externalController;
  const activeController = externalController ?? controllerRef.current!;

  const socketRef = useRef<DrawingSyncSocket | null>(socket);
  socketRef.current = socket;

  const internalDraftStoreRef = useRef<DraftOutboxStore | null>(null);
  const internalCoordinatorRef = useRef<{
    engine: DrawingEngine;
    coordinator: DrawingRecoveryCoordinator;
  } | null>(null);

  let activeCoordinator: DrawingRecoveryCoordinator | null =
    externalCoordinator ?? null;
  let isCoordinatorInternallyOwned = false;

  if (!externalCoordinator && engine) {
    if (
      !internalCoordinatorRef.current ||
      internalCoordinatorRef.current.engine !== engine
    ) {
      internalCoordinatorRef.current?.coordinator.destroy();
      const draftStore =
        externalDraftStore ??
        (internalDraftStoreRef.current ??= new DraftOutboxStore());
      const transport =
        externalTransport ??
        createSocketDrawingRecoveryTransport(() => socketRef.current);
      internalCoordinatorRef.current = {
        engine,
        coordinator: new DrawingRecoveryCoordinator({
          engine,
          controller: activeController,
          draftStore,
          transport,
        }),
      };
    }
    activeCoordinator = internalCoordinatorRef.current.coordinator;
    isCoordinatorInternallyOwned = true;
  } else if (externalCoordinator && internalCoordinatorRef.current) {
    internalCoordinatorRef.current.coordinator.destroy();
    internalCoordinatorRef.current = null;
  }

  const activeScope: DrawingRecoveryScope | null =
    guestId && roomId && roundId ? { guestId, roomId, roundId } : null;
  const scopeRef = useRef<DrawingRecoveryScope | null>(activeScope);
  scopeRef.current = activeScope;

  const coordinatorRef = useRef<DrawingRecoveryCoordinator | null>(
    activeCoordinator,
  );
  coordinatorRef.current = activeCoordinator;

  const [syncState, setSyncState] = useState<DrawingSyncState>(() =>
    activeController.getState(),
  );
  const [recoveryState, setRecoveryState] = useState<DrawingRecoveryState>(
    () =>
      activeCoordinator
        ? activeCoordinator.getState()
        : INITIAL_DRAWING_RECOVERY_STATE,
  );
  const [replaced, setReplaced] = useState(false);

  const bridgeRef = useRef<DrawingRecoveryBridge | null>(null);
  if (!bridgeRef.current) {
    bridgeRef.current = createDrawingRecoveryBridge({
      getScope: () => scopeRef.current,
      getCoordinator: () => coordinatorRef.current,
      getController: () => activeController,
      onReplacedChange: setReplaced,
    });
  }

  useEffect(() => {
    activeController.setSocket(socket);
  }, [activeController, socket]);

  useEffect(() => {
    engine?.setReadOnly(false);
    activeController.setRoundContext(
      roomId && roundId ? { roomId, roundId } : null,
    );
    const currentCoordinator = coordinatorRef.current;
    if (currentCoordinator) {
      const stateScope = currentCoordinator.getState().scope;
      if (
        stateScope &&
        (!guestId ||
          !roomId ||
          !roundId ||
          stateScope.guestId !== guestId ||
          stateScope.roomId !== roomId ||
          stateScope.roundId !== roundId)
      ) {
        currentCoordinator.cancel('scope_changed', 'Drawing scope changed.');
      }
    }
  }, [activeController, engine, guestId, roomId, roundId]);

  useEffect(() => {
    if (!socket || !roomId || !roundId) {
      return;
    }
    return bindRoundSubmissionListeners({
      socket,
      controller: activeController,
      engine,
      guestId,
      roomId,
      roundId,
    });
  }, [activeController, engine, guestId, roomId, roundId, socket]);

  useEffect(() => {
    const cleanup = bindDrawingSyncLifecycle({
      controller: activeController,
      isInternallyOwned,
      onState: setSyncState,
      engine,
      recoveryCoordinator: activeCoordinator,
      isCoordinatorInternallyOwned,
      onRecoveryState: setRecoveryState,
    });

    return () => {
      cleanup();
      if (isCoordinatorInternallyOwned && internalCoordinatorRef.current) {
        if (internalCoordinatorRef.current.coordinator === activeCoordinator) {
          internalCoordinatorRef.current = null;
        }
      }
    };
  }, [
    activeController,
    isInternallyOwned,
    engine,
    activeCoordinator,
    isCoordinatorInternallyOwned,
  ]);

  useEffect(() => {
    return () => {
      internalDraftStoreRef.current?.close();
      internalDraftStoreRef.current = null;
    };
  }, []);

  const flush = useCallback(() => activeController.flush(), [activeController]);
  const markLocked = useCallback(() => {
    engine?.setReadOnly(true);
    activeController.markLocked();
  }, [activeController, engine]);
  const { reconcileSubmission: customReconcileSubmission } = options;
  const submitDrawing = useCallback(
    (params?: { isBlank?: boolean; operations?: DrawingOperation[] }) =>
      activeController.submitRound({
        ...params,
        engine,
        reconcileSubmission:
          customReconcileSubmission ??
          (async (targetRoomId, targetRoundId) => {
            const recovery = await fetchMatchRecovery(targetRoomId);
            if (
              recovery.activeRound?.roundId === targetRoundId &&
              recovery.activeRound.hasSubmitted &&
              guestId
            ) {
              return {
                roomId: targetRoomId,
                roundId: targetRoundId,
                guestId,
                submittedAt: new Date().toISOString(),
                allSubmitted:
                  recovery.match?.status === 'EVALUATING' ||
                  recovery.match?.status === 'ROUND_RESULT' ||
                  recovery.match?.status === 'MATCH_COMPLETED',
              };
            }
            if (recovery.reveal?.roundId === targetRoundId && guestId) {
              return {
                roomId: targetRoomId,
                roundId: targetRoundId,
                guestId,
                submittedAt: recovery.reveal.revealedAt,
                allSubmitted: true,
              };
            }
            return null;
          }),
      }),
    [activeController, customReconcileSubmission, engine, guestId],
  );
  const recover = useCallback(() => bridgeRef.current!.recover(), []);
  const handleReconnectRoomSynced = useCallback(
    (syncedRoomId: string) =>
      bridgeRef.current!.handleReconnectRoomSynced(syncedRoomId),
    [],
  );
  const handleSessionReplaced = useCallback(
    () => bridgeRef.current!.handleSessionReplaced(),
    [],
  );
  const retryPendingCleanup = useCallback(
    () => bridgeRef.current!.retryPendingCleanup(),
    [],
  );
  const getController = useCallback(() => activeController, [activeController]);
  const getRecoveryCoordinator = useCallback(() => coordinatorRef.current, []);

  const submissionConfirmed = activeController.isSubmissionConfirmed();

  return useMemo(
    () => ({
      ...syncState,
      recovery: recoveryState,
      isInteractionAllowed: recoveryState.isInteractionAllowed,
      submissionConfirmed,
      replaced,
      flush,
      markLocked,
      submitDrawing,
      recover,
      handleReconnectRoomSynced,
      handleSessionReplaced,
      retryPendingCleanup,
      getController,
      getRecoveryCoordinator,
    }),
    [
      syncState,
      recoveryState,
      submissionConfirmed,
      replaced,
      flush,
      markLocked,
      submitDrawing,
      recover,
      handleReconnectRoomSynced,
      handleSessionReplaced,
      retryPendingCleanup,
      getController,
      getRecoveryCoordinator,
    ],
  );
}
