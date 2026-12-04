import { useEffect, useRef, useState } from 'react';
import type { DrawingEngine } from '../canvas/DrawingEngine';
import {
  DrawingSyncController,
  type DrawingSyncSocket,
  type DrawingSyncState,
} from '../sync/DrawingSyncController';

export interface UseDrawingSyncOptions {
  socket: DrawingSyncSocket | null;
  engine: DrawingEngine | null;
  roomId: string | null;
  roundId: string | null;
  controller?: DrawingSyncController;
}

export interface DrawingSyncLifecycleParams {
  controller: DrawingSyncController;
  isInternallyOwned: boolean;
  onState: (state: DrawingSyncState) => void;
  engine: DrawingEngine | null;
}

/**
 * Attaches state and engine subscriptions to a DrawingSyncController and returns
 * a cleanup callback that respects controller ownership:
 * - Always unsubscribes the state listener and detaches the engine listener.
 * - Calls stop() only when the controller is internally owned.
 */
export function bindDrawingSyncLifecycle(
  params: DrawingSyncLifecycleParams,
): () => void {
  const unsubscribeState = params.controller.subscribeState(params.onState);
  const detachEngine = params.engine
    ? params.controller.attachEngine(params.engine)
    : null;

  return () => {
    unsubscribeState();
    detachEngine?.();
    if (params.isInternallyOwned) {
      params.controller.stop();
    }
  };
}

/**
 * Connects a DrawingEngine instance to a DrawingSyncController.
 *
 * Ownership semantics:
 * - When `controller` is omitted, an internally owned controller is created for
 *   this hook instance and stopped on unmount; its in-memory outbox is not
 *   guaranteed to survive component unmount/remount.
 * - When `controller` is supplied externally, hook cleanup unsubscribes its
 *   listeners and detaches the engine without stopping or destroying the controller.
 */
export function useDrawingSync(
  options: UseDrawingSyncOptions,
): DrawingSyncState & {
  flush: () => boolean;
  markLocked: () => void;
  getController: () => DrawingSyncController;
} {
  const {
    socket,
    engine,
    roomId,
    roundId,
    controller: externalController,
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

  const [syncState, setSyncState] = useState<DrawingSyncState>(() =>
    activeController.getState(),
  );

  useEffect(() => {
    activeController.setSocket(socket);
  }, [activeController, socket]);

  useEffect(() => {
    activeController.setRoundContext(
      roomId && roundId ? { roomId, roundId } : null,
    );
  }, [activeController, roomId, roundId]);

  useEffect(() => {
    return bindDrawingSyncLifecycle({
      controller: activeController,
      isInternallyOwned,
      onState: setSyncState,
      engine,
    });
  }, [activeController, isInternallyOwned, engine]);

  return {
    ...syncState,
    flush: () => activeController.flush(),
    markLocked: () => activeController.markLocked(),
    getController: () => activeController,
  };
}
