import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  isHostedWebSessionActive,
  pruneHostedWebSessions,
  revokeHostedWebSession,
  touchHostedWebSession,
} from '../memory/hosted-web-sessions.js';

const AUTH_SECRET_FILE = '/run/secrets/hybridclaw_auth_secret';
export const SESSION_COOKIE_NAME = '__Host-hybridclaw_session';
export const SESSION_TTL_SECONDS = 24 * 60 * 60;
export const LOCAL_WEB_SESSION_COOKIE_NAME = 'hybridclaw_local_session';
export const LOCAL_WEB_SESSION_TTL_SECONDS = 12 * 60 * 60;

export interface VerifiedAuthTokenPayload extends Record<string, unknown> {
  exp: number;
}

interface ParsedToken {
  headerSegment: string | null;
  payloadSegment: string;
  signatureSegment: string;
  signedPortion: string;
}

function readSharedSecret(): string {
  try {
    const fileSecret = fs.readFileSync(AUTH_SECRET_FILE, 'utf8').trim();
    if (fileSecret) return fileSecret;
  } catch {
    // Fall back to the environment variable.
  }

  return (process.env.HYBRIDCLAW_AUTH_SECRET || '').trim();
}

export function hasSharedAuthSecret(): boolean {
  return Boolean(readSharedSecret());
}

function parseSignedToken(token: string): ParsedToken | null {
  const trimmed = token.trim();
  if (!trimmed) return null;

  const parts = trimmed.split('.');
  if (parts.length === 2) {
    const [payloadSegment, signatureSegment] = parts;
    if (!payloadSegment || !signatureSegment) return null;
    return {
      headerSegment: null,
      payloadSegment,
      signatureSegment,
      signedPortion: payloadSegment,
    };
  }

  if (parts.length === 3) {
    const [headerSegment, payloadSegment, signatureSegment] = parts;
    if (!headerSegment || !payloadSegment || !signatureSegment) return null;
    return {
      headerSegment,
      payloadSegment,
      signatureSegment,
      signedPortion: `${headerSegment}.${payloadSegment}`,
    };
  }

  return null;
}

function decodeJsonSegment(segment: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(segment, 'base64url').toString('utf8'),
    ) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function normalizeExpirySeconds(
  payload: Record<string, unknown>,
): number | null {
  const candidate =
    payload.exp ?? payload.expiresAt ?? payload.expires_at ?? null;
  const value =
    typeof candidate === 'string' && /^\d+$/.test(candidate.trim())
      ? Number(candidate.trim())
      : candidate;

  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  return value >= 1_000_000_000_000
    ? Math.floor(value / 1000)
    : Math.floor(value);
}

export function safeEqualToken(value: string, expected: string): boolean {
  const valueBuffer = Buffer.from(value);
  const expectedBuffer = Buffer.from(expected);
  if (valueBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(valueBuffer, expectedBuffer);
}

function hasValidSignature(
  signedPortion: string,
  signatureSegment: string,
  secret: string,
): boolean {
  const digest = createHmac('sha256', secret).update(signedPortion).digest();
  return (
    safeEqualToken(signatureSegment, digest.toString('base64url')) ||
    safeEqualToken(signatureSegment, digest.toString('hex'))
  );
}

function verifySignedToken(
  token: string,
  secret: string,
): VerifiedAuthTokenPayload | null {
  const parsed = parseSignedToken(token);
  if (!parsed) return null;

  if (
    !hasValidSignature(parsed.signedPortion, parsed.signatureSegment, secret)
  ) {
    return null;
  }

  if (parsed.headerSegment) {
    const header = decodeJsonSegment(parsed.headerSegment);
    if (header?.alg !== 'HS256') return null;
  }

  const payload = decodeJsonSegment(parsed.payloadSegment);
  if (!payload) return null;

  const exp = normalizeExpirySeconds(payload);
  if (!exp || exp <= Math.floor(Date.now() / 1000)) {
    return null;
  }

  return { ...payload, exp };
}

function requireVerifiedToken(token: string): VerifiedAuthTokenPayload {
  const secret = readSharedSecret();
  if (!secret) {
    throw new Error('HybridClaw auth secret is not configured.');
  }

  const payload = verifySignedToken(token, secret);
  if (!payload) {
    throw new Error('Invalid or expired auth token.');
  }

  return payload;
}

function hostedSessionSigningKey(sharedSecret: string): string {
  return createHmac('sha256', sharedSecret)
    .update('hybridclaw:hosted-web-session:v1')
    .digest('hex');
}

const localWebSessionSecret = randomBytes(32).toString('hex');

function signPayload(payload: Record<string, unknown>, secret: string): string {
  const payloadSegment = Buffer.from(JSON.stringify(payload)).toString(
    'base64url',
  );
  const signatureSegment = createHmac('sha256', secret)
    .update(payloadSegment)
    .digest('base64url');
  return `${payloadSegment}.${signatureSegment}`;
}

export function extractCookieValue(
  cookieHeader: string | string[] | undefined,
  cookieName: string,
): string | null {
  const source = Array.isArray(cookieHeader)
    ? cookieHeader.join('; ')
    : cookieHeader || '';
  if (!source) return null;

  for (const segment of source.split(';')) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const separatorIndex = trimmed.indexOf('=');
    if (separatorIndex <= 0) continue;
    const name = trimmed.slice(0, separatorIndex);
    if (name !== cookieName) continue;
    return trimmed.slice(separatorIndex + 1);
  }

  return null;
}

function appendSetCookie(res: ServerResponse, cookie: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (existing === undefined) {
    res.setHeader('Set-Cookie', cookie);
    return;
  }

  if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing.map(String), cookie]);
    return;
  }

  res.setHeader('Set-Cookie', [String(existing), cookie]);
}

function buildSessionCookieValue(params: {
  name: string;
  token: string;
  ttlSeconds: number;
  expiresAtSeconds: number;
  sameSite: 'Lax' | 'Strict';
  secure?: boolean;
}): string {
  return [
    `${params.name}=${params.token}`,
    'Path=/',
    `Max-Age=${params.ttlSeconds}`,
    `Expires=${new Date(params.expiresAtSeconds * 1000).toUTCString()}`,
    'HttpOnly',
    ...(params.secure ? ['Secure'] : []),
    `SameSite=${params.sameSite}`,
  ].join('; ');
}

// A hosted owner's phone gets its first credential from HybridAI as a pass
// signed like a launch token. The type keeps the two apart: a launch link left
// in a browser's history can never be traded for a device token, and a pass is
// not a console login.
export const DEVICE_HANDOFF_TOKEN_TYPE = 'device-handoff';

export interface VerifiedDeviceHandoff extends VerifiedAuthTokenPayload {
  sub: string;
  jti: string;
}

// A five-minute exchange window bounds the lifetime of spent grant records.
const HOSTED_LAUNCH_MAX_SECONDS = 5 * 60;

export function verifyLaunchToken(
  token: string,
  audience: string,
): VerifiedAuthTokenPayload & { jti: string; session_exp: number } {
  const payload = requireVerifiedToken(token);
  const now = Math.floor(Date.now() / 1000);
  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const jti = typeof payload.jti === 'string' ? payload.jti.trim() : '';
  const sessionExpiresAt = payload.session_exp;
  if (
    payload.typ !== 'launch' ||
    payload.aud !== audience ||
    !sub ||
    !jti ||
    jti.length > 128 ||
    payload.exp > now + HOSTED_LAUNCH_MAX_SECONDS ||
    (payload.nbf !== undefined &&
      (typeof payload.nbf !== 'number' ||
        !Number.isSafeInteger(payload.nbf) ||
        payload.nbf > now)) ||
    typeof sessionExpiresAt !== 'number' ||
    !Number.isSafeInteger(sessionExpiresAt) ||
    sessionExpiresAt <= now
  ) {
    throw new Error('Invalid or expired auth token.');
  }
  return { ...payload, sub, jti, session_exp: sessionExpiresAt };
}

export function verifyDeviceHandoffToken(token: string): VerifiedDeviceHandoff {
  const payload = requireVerifiedToken(token);
  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const jti = typeof payload.jti === 'string' ? payload.jti.trim() : '';
  if (payload.typ !== DEVICE_HANDOFF_TOKEN_TYPE || !sub || !jti) {
    throw new Error('Invalid or expired auth token.');
  }
  return { ...payload, sub, jti };
}

// An upload grant is the only credential a browser on another origin sends to
// `/api/media/upload`. Whoever holds the shared secret signs it for one person
// and says how large that person's file may be. Its key is derived from the
// secret, so no claim makes a grant pass as a launch token or a session.
const MEDIA_UPLOAD_GRANT_KEY_LABEL = 'hybridclaw-media-upload-grant';

export interface VerifiedMediaUploadGrant {
  sub: string;
  maxBytes: number;
}

export function verifyMediaUploadGrant(
  token: string,
): VerifiedMediaUploadGrant | null {
  const secret = readSharedSecret();
  if (!secret) return null;
  const key = createHmac('sha256', secret)
    .update(MEDIA_UPLOAD_GRANT_KEY_LABEL)
    .digest('hex');
  const payload = verifySignedToken(token, key);
  if (!payload) return null;
  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const maxBytes = payload.maxBytes;
  if (
    !sub ||
    typeof maxBytes !== 'number' ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1
  ) {
    return null;
  }
  return { sub, maxBytes };
}

function readHostedSession(req: IncomingMessage): {
  id: string;
  payload: VerifiedAuthTokenPayload;
} | null {
  const token = extractCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
  if (!token) return null;

  try {
    const secret = readSharedSecret();
    if (!secret) return null;
    const payload = verifySignedToken(token, hostedSessionSigningKey(secret));
    if (payload?.typ !== 'session') return null;
    const parsed = parseSignedToken(token);
    if (!parsed) return null;
    return {
      id: createHash('sha256').update(parsed.signedPortion).digest('hex'),
      payload,
    };
  } catch {
    return null;
  }
}

export function getSessionAuthPayload(
  req: IncomingMessage,
): VerifiedAuthTokenPayload | null {
  const session = readHostedSession(req);
  const issuedAt = session?.payload.iat;
  if (
    !session ||
    typeof issuedAt !== 'number' ||
    !Number.isSafeInteger(issuedAt)
  )
    return null;
  try {
    const active = touchHostedWebSession({
      id: session.id,
      issuedAt,
      expiresAt: session.payload.exp,
      now: Math.floor(Date.now() / 1000),
    });
    return active ? session.payload : null;
  } catch {
    return null;
  }
}

const hostedSessionTransports = new Map<string, Set<() => void>>();
const HOSTED_SESSION_TRANSPORT_CHECK_MS = 15_000;

export function trackHostedSessionTransport(
  req: IncomingMessage,
  transport: {
    once(event: 'close', listener: () => void): unknown;
    destroy(): unknown;
  },
): void {
  const session = readHostedSession(req);
  if (!session) return;
  const current = hostedSessionTransports.get(session.id) ?? new Set();
  hostedSessionTransports.set(session.id, current);
  const disconnect = () => {
    cleanup();
    transport.destroy();
  };
  const timer = setInterval(() => {
    try {
      if (isHostedWebSessionActive(session.id, Math.floor(Date.now() / 1000)))
        return;
    } catch {
      // A failure checking durable state expires the live authenticated handle.
    }
    disconnect();
  }, HOSTED_SESSION_TRANSPORT_CHECK_MS);
  timer.unref();
  const cleanup = () => {
    clearInterval(timer);
    current.delete(disconnect);
    if (!current.size) hostedSessionTransports.delete(session.id);
  };
  current.add(disconnect);
  transport.once('close', cleanup);
}

export function revokeHostedSessionCookie(
  req: IncomingMessage,
  res: ServerResponse,
): boolean {
  const session = readHostedSession(req);
  if (session) {
    revokeHostedWebSession(
      session.id,
      session.payload.exp,
      Math.floor(Date.now() / 1000),
    );
  }
  if (session) {
    for (const disconnect of hostedSessionTransports.get(session.id) ?? [])
      disconnect();
  }
  appendSetCookie(
    res,
    buildSessionCookieValue({
      name: SESSION_COOKIE_NAME,
      token: '',
      ttlSeconds: 0,
      expiresAtSeconds: 0,
      sameSite: 'Lax',
      secure: true,
    }),
  );
  return Boolean(session);
}

export function hasSessionAuth(req: IncomingMessage): boolean {
  return getSessionAuthPayload(req) !== null;
}

export function hasLocalWebSessionAuth(req: IncomingMessage): boolean {
  const token = extractCookieValue(
    req.headers.cookie,
    LOCAL_WEB_SESSION_COOKIE_NAME,
  );
  if (!token) return false;

  const payload = verifySignedToken(token, localWebSessionSecret);
  return payload?.typ === 'local-web-session';
}

export function setLocalWebSessionCookie(res: ServerResponse): void {
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + LOCAL_WEB_SESSION_TTL_SECONDS;
  const token = signPayload(
    {
      exp: expiresAt,
      iat: issuedAt,
      typ: 'local-web-session',
    },
    localWebSessionSecret,
  );

  appendSetCookie(
    res,
    buildSessionCookieValue({
      name: LOCAL_WEB_SESSION_COOKIE_NAME,
      token,
      ttlSeconds: LOCAL_WEB_SESSION_TTL_SECONDS,
      expiresAtSeconds: expiresAt,
      sameSite: 'Strict',
    }),
  );
}

export function setSessionCookie(
  res: ServerResponse,
  payload: Record<string, unknown>,
): void {
  const secret = readSharedSecret();
  if (!secret) {
    throw new Error('HybridClaw auth secret is not configured.');
  }

  const issuedAt = Math.floor(Date.now() / 1000);
  pruneHostedWebSessions(issuedAt);
  const sourceExpiry =
    payload.typ === 'session' ? payload.exp : payload.session_exp;
  const expiresAt =
    typeof sourceExpiry === 'number'
      ? Math.min(sourceExpiry, issuedAt + SESSION_TTL_SECONDS)
      : issuedAt + SESSION_TTL_SECONDS;
  if (expiresAt <= issuedAt) throw new Error('Hosted login has expired.');
  const token = signPayload(
    {
      ...payload,
      exp: expiresAt,
      iat: issuedAt,
      sid: randomBytes(32).toString('base64url'),
      typ: 'session',
    },
    hostedSessionSigningKey(secret),
  );

  appendSetCookie(
    res,
    buildSessionCookieValue({
      name: SESSION_COOKIE_NAME,
      token,
      ttlSeconds: expiresAt - issuedAt,
      expiresAtSeconds: expiresAt,
      sameSite: 'Lax',
      secure: true,
    }),
  );
}
