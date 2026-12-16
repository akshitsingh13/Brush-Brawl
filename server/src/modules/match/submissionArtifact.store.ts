import {
  drawingOperationsArraySchema,
  MAX_DRAWING_SNAPSHOT_BYTES,
  type DrawingOperation,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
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

export function parseSubmissionArtifactPath(imagePath: string): {
  readonly roomId: string;
  readonly roundId: string;
  readonly guestId: string;
} | null {
  const match = /^submissions\/([^/]+)\/([^/]+)\/([^/]+)\.json$/.exec(
    imagePath,
  );
  if (!match) {
    return null;
  }
  return {
    roomId: match[1]!,
    roundId: match[2]!,
    guestId: match[3]!,
  };
}

/**
 * Validates canonical visible operations and enforces the maximum snapshot size.
 */
export function validateCanonicalDrawing(
  operations: readonly DrawingOperation[],
): {
  readonly visibleOps: DrawingOperation[];
  readonly byteSize: number;
} {
  const visibleOps = canonicalizeVisibleOperations(operations);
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

  return { visibleOps, byteSize };
}

/**
 * Safe in-memory submission artifact store for isolated unit tests.
 */
export class InMemorySubmissionArtifactStore implements SubmissionArtifactStore {
  private readonly artifacts = new Map<string, StoredDrawingArtifact>();

  async saveCanonicalDrawing(
    params: SaveCanonicalDrawingParams,
  ): Promise<{ readonly imagePath: string }> {
    const { visibleOps, byteSize } = validateCanonicalDrawing(
      params.operations,
    );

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

export type SubmissionArtifactPrismaClient = Pick<
  PrismaClient,
  'drawingSubmission'
>;

/**
 * Durable PostgreSQL-backed submission artifact store reading/clearing canonical
 * `DrawingOperation[]` JSONB persisted on `DrawingSubmission.operationsJson`.
 */
export class PostgresSubmissionArtifactStore implements SubmissionArtifactStore {
  constructor(private readonly prisma?: SubmissionArtifactPrismaClient) {}

  private getClient(): SubmissionArtifactPrismaClient {
    return this.prisma ?? getPrismaClient();
  }

  async saveCanonicalDrawing(
    params: SaveCanonicalDrawingParams,
  ): Promise<{ readonly imagePath: string }> {
    const { visibleOps } = validateCanonicalDrawing(params.operations);
    const imagePath = buildSubmissionArtifactPath(
      params.roomId,
      params.roundId,
      params.guestId,
    );

    await this.getClient().drawingSubmission.updateMany({
      where: {
        roundId: params.roundId,
        guestId: params.guestId,
      },
      data: {
        imagePath,
        operationsJson: visibleOps as unknown as Prisma.InputJsonValue,
      },
    });

    return { imagePath };
  }

  async getArtifact(imagePath: string): Promise<StoredDrawingArtifact | null> {
    const parsedPath = parseSubmissionArtifactPath(imagePath);
    if (!parsedPath) {
      return null;
    }

    const submission = await this.getClient().drawingSubmission.findUnique({
      where: {
        roundId_guestId: {
          roundId: parsedPath.roundId,
          guestId: parsedPath.guestId,
        },
      },
      include: {
        round: {
          include: {
            match: true,
          },
        },
      },
    });

    if (
      !submission ||
      submission.isBlank ||
      submission.imagePath !== imagePath ||
      submission.round.match.roomId !== parsedPath.roomId ||
      submission.operationsJson === null
    ) {
      return null;
    }

    const parsedOps = drawingOperationsArraySchema.safeParse(
      submission.operationsJson,
    );
    if (!parsedOps.success || parsedOps.data.length === 0) {
      return null;
    }

    const byteSize = Buffer.byteLength(JSON.stringify(parsedOps.data), 'utf8');
    if (byteSize > MAX_DRAWING_SNAPSHOT_BYTES) {
      return null;
    }
    return {
      imagePath,
      roomId: parsedPath.roomId,
      matchId: submission.round.matchId,
      roundId: parsedPath.roundId,
      guestId: parsedPath.guestId,
      operations: parsedOps.data,
      byteSize,
      savedAt: submission.submittedAt.toISOString(),
    };
  }

  async deleteArtifact(imagePath: string): Promise<void> {
    const parsedPath = parseSubmissionArtifactPath(imagePath);
    if (!parsedPath) {
      return;
    }

    await this.getClient().drawingSubmission.updateMany({
      where: {
        roundId: parsedPath.roundId,
        guestId: parsedPath.guestId,
        imagePath,
      },
      data: {
        operationsJson: Prisma.DbNull,
      },
    });
  }

  clearRoom(): void {
    // Durable PostgreSQL artifacts are cleaned up via Room deletion cascade.
  }

  clearAll(): void {
    // Durable PostgreSQL artifacts must survive server restarts.
  }
}

export const defaultSubmissionArtifactStore =
  new PostgresSubmissionArtifactStore();
