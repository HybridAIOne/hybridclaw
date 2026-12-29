import { createHmac } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hosted-web-session-');
useCleanMocks({ unstubAllEnvs: true });
beforeEach(() => vi.stubEnv('HYBRIDCLAW_DATA_DIR', makeTempDir()));

const ORIGINAL_HYBRIDCLAW_AUTH_SECRET = process.env.HYBRIDCLAW_AUTH_SECRET;

function signAuthPayload(
  payload: Record<string, unknown>,
  secret: string,
): string {
  const payloadSegment = Buffer.from(JSON.stringify(payload)).toString(
    'base64url',
  );
  const signature = createHmac('sha256', secret)
    .update(payloadSegment)
    .digest('base64url');
  return `${payloadSegment}.${signature}`;
}

const LAUNCH_AUDIENCE = 'https://console.example.com';

function launchClaims(exp: number): Record<string, unknown> {
  return {
    typ: 'launch',
    aud: LAUNCH_AUDIENCE,
    jti: 'grant-1',
    sub: 'user-1',
    exp,
    session_exp: exp + 3600,
  };
}

function makeResponse() {
  const headers: Record<string, string | string[]> = {};

  return {
    headers,
    getHeader(name: string) {
      return headers[name];
    },
    setHeader(name: string, value: string | string[]) {
      headers[name] = value;
    },
  };
}

afterEach(async () => {
  const { closeDatabase } = await import('../src/memory/database.ts');
  closeDatabase();
  vi.useRealTimers();
  vi.resetModules();
  if (ORIGINAL_HYBRIDCLAW_AUTH_SECRET === undefined) {
    delete process.env.HYBRIDCLAW_AUTH_SECRET;
  } else {
    process.env.HYBRIDCLAW_AUTH_SECRET = ORIGINAL_HYBRIDCLAW_AUTH_SECRET;
  }
});

describe('gateway auth token helpers', () => {
  test('compares tokens without throwing on length mismatches', async () => {
    const { safeEqualToken } = await import('../src/gateway/auth-token.ts');

    expect(safeEqualToken('test-token', 'test-token')).toBe(true);
    expect(safeEqualToken('test-token', 'test-token-extra')).toBe(false);
    expect(safeEqualToken('test-token-extra', 'test-token')).toBe(false);
    expect(safeEqualToken('test-token', 'test-tokex')).toBe(false);
  });

  test('verifies a valid launch token signed with the shared secret', async () => {
    process.env.HYBRIDCLAW_AUTH_SECRET = 'unit-secret';
    const { verifyLaunchToken } = await import('../src/gateway/auth-token.ts');
    const token = signAuthPayload(
      launchClaims(Math.floor(Date.now() / 1000) + 60),
      'unit-secret',
    );

    expect(verifyLaunchToken(token, LAUNCH_AUDIENCE)).toMatchObject({
      sub: 'user-1',
    });
    expect(() =>
      verifyLaunchToken(token, 'https://other.example.com'),
    ).toThrow();
  });

  test('keeps device handoff passes and launch tokens apart', async () => {
    process.env.HYBRIDCLAW_AUTH_SECRET = 'unit-secret';
    const { verifyDeviceHandoffToken, verifyLaunchToken } = await import(
      '../src/gateway/auth-token.ts'
    );
    const exp = Math.floor(Date.now() / 1000) + 60;
    const pass = signAuthPayload(
      { exp, sub: 'user-1', jti: 'pass-1', typ: 'device-handoff' },
      'unit-secret',
    );
    expect(verifyDeviceHandoffToken(pass)).toMatchObject({
      sub: 'user-1',
      jti: 'pass-1',
    });
    expect(() => verifyLaunchToken(pass, LAUNCH_AUDIENCE)).toThrow();

    const launch = signAuthPayload(launchClaims(exp), 'unit-secret');
    expect(verifyLaunchToken(launch, LAUNCH_AUDIENCE)).toMatchObject({
      sub: 'user-1',
    });
    expect(() => verifyDeviceHandoffToken(launch)).toThrow();
    for (const payload of [
      { exp, jti: 'pass-1', typ: 'device-handoff' },
      { exp, sub: 'user-1', typ: 'device-handoff' },
      { exp: exp - 120, sub: 'user-1', jti: 'pass-1', typ: 'device-handoff' },
    ]) {
      expect(() =>
        verifyDeviceHandoffToken(signAuthPayload(payload, 'unit-secret')),
      ).toThrow();
    }
    expect(() =>
      verifyDeviceHandoffToken(
        signAuthPayload(
          { exp, sub: 'user-1', jti: 'pass-1', typ: 'device-handoff' },
          'other-secret',
        ),
      ),
    ).toThrow();
  });

  test('rejects tampered or expired launch tokens', async () => {
    process.env.HYBRIDCLAW_AUTH_SECRET = 'unit-secret';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-17T12:00:00.000Z'));
    const { verifyLaunchToken } = await import('../src/gateway/auth-token.ts');
    const validToken = signAuthPayload(
      launchClaims(Math.floor(Date.now() / 1000) + 60),
      'unit-secret',
    );
    const expiredToken = signAuthPayload(
      launchClaims(Math.floor(Date.now() / 1000) - 1),
      'unit-secret',
    );

    expect(() => verifyLaunchToken(`${validToken}x`, LAUNCH_AUDIENCE)).toThrow(
      'Invalid or expired auth token.',
    );
    expect(() => verifyLaunchToken(expiredToken, LAUNCH_AUDIENCE)).toThrow(
      'Invalid or expired auth token.',
    );
  });

  test('sets an HttpOnly signed session cookie that expires after inactivity', async () => {
    process.env.HYBRIDCLAW_AUTH_SECRET = 'unit-secret';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-17T12:00:00.000Z'));
    const { SESSION_COOKIE_NAME, hasSessionAuth, setSessionCookie } =
      await import('../src/gateway/auth-token.ts');
    const res = makeResponse();

    setSessionCookie(res as never, { sub: 'user-1' });

    const setCookieHeader = res.headers['Set-Cookie'];
    expect(setCookieHeader).toEqual(
      expect.stringContaining(`${SESSION_COOKIE_NAME}=`),
    );
    expect(SESSION_COOKIE_NAME).toMatch(/^__Host-/);
    expect(setCookieHeader).toEqual(
      expect.stringContaining('; HttpOnly; Secure;'),
    );
    expect(setCookieHeader).toEqual(expect.stringContaining('; Path=/;'));
    expect(setCookieHeader).not.toContain('Domain=');
    expect(setCookieHeader).toEqual(expect.stringContaining('Max-Age=86400'));

    const sessionCookie = String(setCookieHeader).split(';', 1)[0];
    expect(
      hasSessionAuth({
        headers: {
          cookie: sessionCookie,
        },
      } as never),
    ).toBe(true);

    vi.setSystemTime(new Date('2026-03-17T12:30:01.000Z'));
    expect(
      hasSessionAuth({
        headers: {
          cookie: sessionCookie,
        },
      } as never),
    ).toBe(false);
  });

  test('logout expires the cookie and revokes the hosted session across database reopen', async () => {
    process.env.HYBRIDCLAW_AUTH_SECRET = 'unit-secret';
    const {
      hasSessionAuth,
      setSessionCookie,
      revokeHostedSessionCookie,
      trackHostedSessionTransport,
    } = await import('../src/gateway/auth-token.ts');
    const { closeDatabase } = await import('../src/memory/database.ts');
    const response = makeResponse();
    setSessionCookie(response as never, { sub: 'user-1' });
    const cookie = String(response.headers['Set-Cookie']).split(';', 1)[0];
    const request = { headers: { cookie } } as never;
    expect(hasSessionAuth(request)).toBe(true);
    const destroy = vi.fn();
    trackHostedSessionTransport(request, { once: vi.fn(), destroy });
    const logout = makeResponse();
    expect(revokeHostedSessionCookie(request, logout as never)).toBe(true);
    expect(logout.headers['Set-Cookie']).toEqual(
      expect.stringContaining('Max-Age=0'),
    );
    expect(destroy).toHaveBeenCalledOnce();
    closeDatabase();
    expect(hasSessionAuth(request)).toBe(false);
  });
});
