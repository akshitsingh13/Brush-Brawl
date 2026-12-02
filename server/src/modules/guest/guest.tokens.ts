import { createHash, randomBytes } from 'node:crypto';

export const GUEST_SESSION_COOKIE_NAME = 'db_guest_session';
export const GUEST_SESSION_TTL_DAYS = 7;
export const GUEST_SESSION_TTL_SECONDS = GUEST_SESSION_TTL_DAYS * 24 * 60 * 60;
export const GUEST_SESSION_TTL_MS = GUEST_SESSION_TTL_SECONDS * 1000;

/**
 * Generates a 256-bit cryptographically secure, URL-safe guest session token.
 */
export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Computes the SHA-256 hex digest of a raw session token for database storage.
 */
export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

/**
 * Safely parses an HTTP Cookie header into a key-value map.
 * Handles missing headers, malformed percent-encoding, and duplicate names (first wins).
 */
export function parseCookies(
  cookieHeader: string | undefined,
): Record<string, string> {
  if (!cookieHeader) {
    return {};
  }

  const cookies: Record<string, string> = {};

  for (const part of cookieHeader.split(';')) {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex <= 0) {
      continue;
    }

    const rawName = part.slice(0, separatorIndex).trim();
    const rawValue = part.slice(separatorIndex + 1).trim();
    if (!rawName) {
      continue;
    }

    let name: string;
    let value: string;
    try {
      name = decodeURIComponent(rawName);
      value = decodeURIComponent(rawValue);
    } catch {
      continue;
    }

    if (!(name in cookies)) {
      cookies[name] = value;
    }
  }

  return cookies;
}

/**
 * Serializes the HttpOnly guest session Set-Cookie header.
 */
export function buildSessionCookieHeader(
  rawToken: string,
  isProduction: boolean,
): string {
  const attributes = [
    `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${GUEST_SESSION_TTL_SECONDS}`,
  ];

  if (isProduction) {
    attributes.push('Secure');
  }

  return attributes.join('; ');
}

/**
 * Serializes a Set-Cookie header that clears the guest session cookie.
 */
export function buildClearSessionCookieHeader(isProduction: boolean): string {
  const attributes = [
    `${GUEST_SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];

  if (isProduction) {
    attributes.push('Secure');
  }

  return attributes.join('; ');
}
