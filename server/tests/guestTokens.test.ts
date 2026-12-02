import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AppError, errorHandler } from '../dist/middleware/errorHandler.js';
import {
  GUEST_SESSION_COOKIE_NAME,
  GUEST_SESSION_TTL_SECONDS,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  generateSessionToken,
  hashSessionToken,
  parseCookies,
} from '../dist/modules/guest/guest.tokens.js';

function createMockResponse() {
  let statusCode = 200;
  let jsonBody: unknown = undefined;

  const res = {
    headersSent: false,
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      jsonBody = body;
      return this;
    },
  } as unknown as Response;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody,
  };
}

describe('guest.tokens', () => {
  it('generates unique 256-bit base64url session tokens', () => {
    const tokenA = generateSessionToken();
    const tokenB = generateSessionToken();

    expect(tokenA).not.toBe(tokenB);
    expect(tokenA).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokenB).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('hashes tokens deterministically using SHA-256 without returning the raw token', () => {
    const raw = 'sample-raw-token';
    const hashA = hashSessionToken(raw);
    const hashB = hashSessionToken(raw);

    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).not.toContain(raw);
  });

  it('parses Cookie headers safely including missing, malformed, and duplicate names', () => {
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies('')).toEqual({});
    expect(
      parseCookies(
        `${GUEST_SESSION_COOKIE_NAME}=first_val; other=abc; ${GUEST_SESSION_COOKIE_NAME}=second_val; bad=%E0%A4%A; emptykey`,
      ),
    ).toEqual({
      [GUEST_SESSION_COOKIE_NAME]: 'first_val',
      other: 'abc',
    });
  });

  it('builds Set-Cookie headers with HttpOnly, Path=/, SameSite=Lax, 7-day Max-Age, and production-only Secure', () => {
    const devCookie = buildSessionCookieHeader('tok_123', false);
    expect(devCookie).toContain(`${GUEST_SESSION_COOKIE_NAME}=tok_123`);
    expect(devCookie).toContain('Path=/');
    expect(devCookie).toContain('HttpOnly');
    expect(devCookie).toContain('SameSite=Lax');
    expect(devCookie).toContain(`Max-Age=${GUEST_SESSION_TTL_SECONDS}`);
    expect(devCookie).not.toContain('Secure');

    const prodCookie = buildSessionCookieHeader('tok_123', true);
    expect(prodCookie).toContain('; Secure');

    const clearDev = buildClearSessionCookieHeader(false);
    expect(clearDev).toContain(`${GUEST_SESSION_COOKIE_NAME}=;`);
    expect(clearDev).toContain('Max-Age=0');
    expect(clearDev).not.toContain('Secure');

    const clearProd = buildClearSessionCookieHeader(true);
    expect(clearProd).toContain('Max-Age=0');
    expect(clearProd).toContain('; Secure');
  });
});

describe('errorHandler', () => {
  const req = {} as Request;
  const next: NextFunction = vi.fn();

  it('formats ZodError as 400 VALIDATION_ERROR', () => {
    const schema = z.object({ username: z.string().min(3) });
    const parsed = schema.safeParse({ username: 'a' });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;

    const mock = createMockResponse();
    errorHandler(parsed.error, req, mock.res, next);

    expect(mock.getStatus()).toBe(400);
    expect(mock.getBody()).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        details: [{ path: 'username' }],
      },
    });
  });

  it('formats malformed JSON SyntaxError as 400 VALIDATION_ERROR', () => {
    const syntaxErr = Object.assign(new SyntaxError('Unexpected token'), {
      status: 400,
    });
    const mock = createMockResponse();

    errorHandler(syntaxErr, req, mock.res, next);

    expect(mock.getStatus()).toBe(400);
    expect(mock.getBody()).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Malformed JSON request body',
      },
    });
  });

  it('formats AppError using its statusCode and ApiErrorCode', () => {
    const mock = createMockResponse();
    errorHandler(
      new AppError(409, 'CONFLICT', 'Duplicate conflict'),
      req,
      mock.res,
      next,
    );

    expect(mock.getStatus()).toBe(409);
    expect(mock.getBody()).toEqual({
      error: {
        code: 'CONFLICT',
        message: 'Duplicate conflict',
      },
    });
  });

  it('returns safe 500 INTERNAL_ERROR for unexpected errors without exposing details', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mock = createMockResponse();

    errorHandler(
      new Error('postgres://secret-password@internal-db'),
      req,
      mock.res,
      next,
    );

    expect(mock.getStatus()).toBe(500);
    expect(mock.getBody()).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
      },
    });
    expect(JSON.stringify(mock.getBody())).not.toContain('secret-password');
    consoleSpy.mockRestore();
  });
});
