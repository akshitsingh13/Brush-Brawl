import {
  REPORT_CONTEXT_WINDOW,
  REPORT_RETENTION_DAYS,
  createReportRequestSchema,
  createReportResponseSchema,
  roomIdParamsSchema,
  type CreateReportResponse,
  type GuestIdentity,
  type LobbyChatMessage,
  type ReportReason,
} from '@draw-battle/shared';
import { getPrismaClient } from '../../database/prisma.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';
import {
  defaultLobbyChatStore,
  type LobbyChatStore,
} from '../rooms/lobbyChat.store.js';

export type ReportsPrismaClient = Pick<PrismaClient, 'room' | 'report'>;

export interface CreateReportDeps {
  prisma?: ReportsPrismaClient;
  lobbyChatStore?: LobbyChatStore;
  now?: () => Date;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

function serializeContextMessage(
  msg: LobbyChatMessage,
): Prisma.InputJsonObject {
  return {
    id: msg.id,
    senderGuestId: msg.senderGuestId,
    senderUsername: msg.senderUsername,
    text: msg.text,
    createdAt: msg.createdAt,
  };
}

/**
 * Validates active room membership, locates the target chat message and its surrounding context,
 * prevents duplicate or self-reports, and persists a 30-day private Report record.
 */
export async function createReport(
  reporter: GuestIdentity,
  rawRoomId: string,
  rawBody: { messageId: string; reason: ReportReason },
  deps: CreateReportDeps = {},
): Promise<CreateReportResponse> {
  const prisma = deps.prisma ?? getPrismaClient();
  const lobbyChatStore = deps.lobbyChatStore ?? defaultLobbyChatStore;
  const now = deps.now ? deps.now() : new Date();

  const { roomId } = roomIdParamsSchema.parse({ roomId: rawRoomId });
  const { messageId, reason } = createReportRequestSchema.parse(rawBody);

  const room = await prisma.room.findUnique({
    where: { id: roomId },
    include: {
      memberships: {
        where: { leftAt: null },
        select: { guestId: true },
      },
    },
  });

  if (!room || room.closedAt !== null) {
    throw new AppError(404, 'NOT_FOUND', 'Room not found.');
  }

  const isActiveMember = room.memberships.some(
    (m) => m.guestId === reporter.guestId,
  );
  if (!isActiveMember) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Only active room members can submit reports.',
    );
  }

  const messages = lobbyChatStore.getMessages(roomId);
  const targetIndex = messages.findIndex((m) => m.id === messageId);
  if (targetIndex === -1) {
    throw new AppError(
      404,
      'NOT_FOUND',
      'The reported chat message was not found in this room.',
    );
  }

  const targetMessage = messages[targetIndex]!;
  if (targetMessage.senderGuestId === reporter.guestId) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'You cannot report your own message.',
    );
  }

  const existing = await prisma.report.findUnique({
    where: {
      reporterGuestId_messageId: {
        reporterGuestId: reporter.guestId,
        messageId,
      },
    },
  });
  if (existing) {
    throw new AppError(
      409,
      'CONFLICT',
      'You have already reported this message.',
    );
  }

  const beforeStart = Math.max(0, targetIndex - REPORT_CONTEXT_WINDOW);
  const afterEnd = Math.min(
    messages.length,
    targetIndex + REPORT_CONTEXT_WINDOW + 1,
  );
  const contextJson: Prisma.InputJsonObject = {
    before: messages
      .slice(beforeStart, targetIndex)
      .map(serializeContextMessage),
    reported: serializeContextMessage(targetMessage),
    after: messages
      .slice(targetIndex + 1, afterEnd)
      .map(serializeContextMessage),
  };

  const expiresAt = new Date(
    now.getTime() + REPORT_RETENTION_DAYS * MS_PER_DAY,
  );

  try {
    const created = await prisma.report.create({
      data: {
        roomId,
        reporterGuestId: reporter.guestId,
        reportedGuestId: targetMessage.senderGuestId,
        messageId,
        reason,
        reportedMessageText: targetMessage.text,
        contextJson,
        expiresAt,
      },
    });

    return createReportResponseSchema.parse({
      report: {
        id: created.id,
        roomId: created.roomId,
        messageId: created.messageId,
        reason: created.reason,
        createdAt: created.createdAt.toISOString(),
        expiresAt: created.expiresAt.toISOString(),
      },
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new AppError(
        409,
        'CONFLICT',
        'You have already reported this message.',
      );
    }
    throw error;
  }
}

/**
 * Deletes reports whose 30-day retention deadline has elapsed while preserving
 * all active (non-expired) reports.
 */
export async function cleanupExpiredReports(
  deps: {
    prisma?: Pick<PrismaClient, 'report'>;
    now?: () => Date;
  } = {},
): Promise<number> {
  const prisma = deps.prisma ?? getPrismaClient();
  const now = deps.now ? deps.now() : new Date();
  const result = await prisma.report.deleteMany({
    where: {
      expiresAt: { lte: now },
    },
  });
  return result.count;
}
