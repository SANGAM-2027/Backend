import type { Request, Response } from 'express';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from './auth.constants.js';
import { opaqueTokenSchema } from './auth.schemas.js';
import { safeEqual } from './session-token.js';
import { ApiProblem } from '../http/api-problem.js';

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    const raw = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function sessionTokenFrom(request: Request): string | undefined {
  const raw = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
  const parsed = opaqueTokenSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function requireCsrf(request: Request): void {
  const header = opaqueTokenSchema.safeParse(singleHeader(request.headers['x-csrf-token']));
  const cookie = opaqueTokenSchema.safeParse(readCookie(request.headers.cookie, CSRF_COOKIE_NAME));
  if (!header.success || !cookie.success || !safeEqual(header.data, cookie.data)) {
    throw new ApiProblem(403, 'CSRF_FAILED', 'Request blocked', 'Refresh the page and try again.');
  }
}

function resolveSameSite(): 'lax' | 'none' | 'strict' {
  const raw = process.env.SESSION_COOKIE_SAME_SITE?.trim().toLowerCase();
  if (raw === 'none' || raw === 'strict' || raw === 'lax') {
    return raw;
  }
  return 'lax';
}

export function writeSessionCookies(
  response: Response,
  input: { sessionToken: string; csrfToken: string; maxAgeMs: number; secure: boolean },
): void {
  const base = {
    secure: input.secure,
    sameSite: resolveSameSite(),
    path: '/',
    maxAge: input.maxAgeMs,
  };
  response.cookie(SESSION_COOKIE_NAME, input.sessionToken, { ...base, httpOnly: true });
  response.cookie(CSRF_COOKIE_NAME, input.csrfToken, { ...base, httpOnly: false });
}

export function clearSessionCookies(response: Response, secure: boolean): void {
  const base = { secure, sameSite: resolveSameSite(), path: '/' };
  response.clearCookie(SESSION_COOKIE_NAME, { ...base, httpOnly: true });
  response.clearCookie(CSRF_COOKIE_NAME, { ...base, httpOnly: false });
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}
