import {
  createValidationErrorResponse,
  type ApiErrorCode,
  type ApiErrorResponse,
  type ValidationIssue,
} from '@draw-battle/shared';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

/**
 * Application error mapped to a safe HTTP status and ApiErrorResponse payload.
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ApiErrorCode;
  readonly details?: ValidationIssue[];

  constructor(
    statusCode: number,
    code: ApiErrorCode,
    message: string,
    details?: ValidationIssue[],
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function isMalformedJsonError(err: unknown): boolean {
  return (
    err instanceof SyntaxError &&
    typeof (err as { status?: unknown }).status === 'number' &&
    (err as { status?: number }).status === 400
  );
}

function isPayloadTooLargeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const candidate = err as { status?: unknown; type?: unknown };
  return candidate.status === 413 || candidate.type === 'entity.too.large';
}

/**
 * Centralized Express 5 JSON error middleware using the shared ApiErrorResponse contract.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json(createValidationErrorResponse(err));
    return;
  }

  if (isMalformedJsonError(err)) {
    const payload: ApiErrorResponse = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Malformed JSON request body',
      },
    };
    res.status(400).json(payload);
    return;
  }

  if (isPayloadTooLargeError(err)) {
    const payload: ApiErrorResponse = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request payload is too large',
      },
    };
    res.status(413).json(payload);
    return;
  }

  if (err instanceof AppError) {
    const payload: ApiErrorResponse = {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    };
    res.status(err.statusCode).json(payload);
    return;
  }

  const safeType = err instanceof Error ? err.name : 'UnknownError';
  console.error(`[server] unhandled error (${safeType})`);

  const payload: ApiErrorResponse = {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    },
  };
  res.status(500).json(payload);
}
