import {
  drawingOperationsArraySchema,
  MAX_DRAWING_SNAPSHOT_BYTES,
  type DrawingOperation,
} from '@draw-battle/shared';
import { AppError } from '../../middleware/errorHandler.js';

export interface SaveCanonicalDrawingParams {
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly guestId: string;
  readonly operations: readonly DrawingOperation[];
  readonly savedAt?: Date;
}

export interface StoredDrawingArtifact {
  readonly imagePath: string;
  readonly roomId: string;
  readonly matchId: string;
  readonly roundId: string;
  readonly guestId: string;
  readonly operations: readonly DrawingOperation[];
  readonly byteSize: number;
  readonly savedAt: string;
}

export interface SubmissionArtifactStore {
  saveCanonicalDrawing(
    params: SaveCanonicalDrawingParams,
  ): Promise<{ readonly imagePath: string }>;
  getArtifact(imagePath: string): Promise<StoredDrawingArtifact | null>;
  deleteArtifact(imagePath: string): Promise<void>;
  clearRoom?(roomId: string): void;
  clearAll?(): void;
}

/**
 * Strips operations hidden before the most recent `clear` operation so blank
 * and non-blank detection reflects only visible canvas content.
 */
export function canonicalizeVisibleOperations(
  operations: readonly DrawingOperation[],
): DrawingOperation[] {
  const parsed = drawingOperationsArraySchema.parse(operations);
  let lastClearIndex = -1;
  for (let i = parsed.length - 1; i >= 0; i--) {
    if (parsed[i]!.type === 'clear') {
      lastClearIndex = i;
      break;
    }
  }
  const visible =
    lastClearIndex >= 0 ? parsed.slice(lastClearIndex + 1) : parsed;
  return visible.map((op) => ({ ...op }));
}

export function buildSubmissionArtifactPath(
  roomId: string,
  roundId: string,
  guestId: string,
): string {
  return `submissions/${roomId}/${roundId}/${guestId}.json`;
}

/**
 * Safe in-memory submission artifact store used until Supabase Storage is
 * configured. Preserves the server-only private artifact reference boundary.
 */
export class InMemorySubmissionArtifactStore implements SubmissionArtifactStore {
  private readonly artifacts = new Map<string, StoredDrawingArtifact>();

  async saveCanonicalDrawing(
    params: SaveCanonicalDrawingParams,
  ): Promise<{ readonly imagePath: string }> {
    const visibleOps = canonicalizeVisibleOperations(params.operations);
    if (visibleOps.length === 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Cannot store a blank drawing as a non-blank submission artifact.',
      );
    }

    const serialized = JSON.stringify(visibleOps);
    const byteSize = Buffer.byteLength(serialized, 'utf8');
    if (byteSize > MAX_DRAWING_SNAPSHOT_BYTES) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Submitted drawing exceeds maximum allowed size.',
      );
    }

    const imagePath = buildSubmissionArtifactPath(
      params.roomId,
      params.roundId,
      params.guestId,
    );
    const savedAt = (params.savedAt ?? new Date()).toISOString();

    this.artifacts.set(imagePath, {
      imagePath,
      roomId: params.roomId,
      matchId: params.matchId,
      roundId: params.roundId,
      guestId: params.guestId,
      operations: visibleOps,
      byteSize,
      savedAt,
    });

    return { imagePath };
  }

  async getArtifact(imagePath: string): Promise<StoredDrawingArtifact | null> {
    return this.artifacts.get(imagePath) ?? null;
  }

  async deleteArtifact(imagePath: string): Promise<void> {
    this.artifacts.delete(imagePath);
  }

  clearRoom(roomId: string): void {
    for (const [key, artifact] of this.artifacts.entries()) {
      if (artifact.roomId === roomId) {
        this.artifacts.delete(key);
      }
    }
  }

  clearAll(): void {
    this.artifacts.clear();
  }
}

export const defaultSubmissionArtifactStore =
  new InMemorySubmissionArtifactStore();
