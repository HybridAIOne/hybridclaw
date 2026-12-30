import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, expect, test, vi } from 'vitest';

import { recordAuditEvent } from '../src/audit/audit-events.js';
import { fillBrowserField } from '../src/browser/playwright-utils.js';
import {
  handleApiBrowserSignInLookup,
  handleApiSignIns,
  SIGN_INS_PATH,
} from '../src/gateway/gateway-browser-sign-ins.js';
import {
  handleApiSecretInject,
  resolveDomSecretForInjection,
  resolveStoredSecretForInjection,
} from '../src/gateway/gateway-secret-injection.js';
import {
  resolveAdminRbacAction,
  SIGN_IN_ONCE_PATH,
} from '../src/security/admin-rbac.js';
import { ONE_TIME_SIGN_IN_TTL_MS } from '../src/security/browser-one-time-sign-ins.js';
import { withResolvedSecretLeakRules } from '../src/security/secret-leak-corpus.js';

vi.mock('../src/audit/audit-events.js', () => ({
  makeAuditRunId: () => 'test-run',
  recordAuditEvent: vi.fn(),
}));
vi.mock('../src/security/runtime-secrets.js', async (original) => ({
  ...(await original<typeof import('../src/security/runtime-secrets.js')>()),
  listRuntimeSecretMetadata: () => [],
  readStoredRuntimeSecret: () => null,
  saveNamedRuntimeSecrets: vi.fn(() => {
    throw new Error('One-time sign-ins must not reach the stored vault.');
  }),
}));

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function request(body: object, method = 'POST'): IncomingMessage {
  return Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method,
  }) as unknown as IncomingMessage;
}

function response() {
  const setHeader = vi.fn();
  const writeHead = vi.fn();
  const end = vi.fn<(body: string) => void>();
  return {
    res: { setHeader, writeHead, end } as unknown as ServerResponse,
    json: () => JSON.parse(end.mock.calls[0]?.[0] || '{}'),
    setHeader,
    writeHead,
  };
}

const host = 'login.example.com';
const sessionId = 'ios-example-chat';
const username = 'user@example.com';
const password = ' synthetic-password ';
const emptyRules = { rules: [], sourcePath: null };

async function lookup(targetHost = host, targetSessionId = sessionId) {
  const result = response();
  await handleApiBrowserSignInLookup(
    request({ host: targetHost, sessionId: targetSessionId }),
    result.res,
  );
  return result.json();
}

async function provide() {
  const result = response();
  await handleApiSignIns(
    request({ host, sessionId, username, password }),
    result.res,
    SIGN_IN_ONCE_PATH,
    { actor: 'test-phone' },
  );
  expect(result.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  expect(result.writeHead.mock.calls[0]?.[0]).toBe(200);
  expect(result.json()).toEqual({ host, username: true });
}

test('the phone can provide a sign-in without adding it to Saved logins', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  expect(resolveAdminRbacAction(SIGN_IN_ONCE_PATH, 'POST')).toBe(
    'sign_ins.manage',
  );
  await provide();
  const listed = response();
  await handleApiSignIns(request({}, 'GET'), listed.res, SIGN_INS_PATH, {});
  expect(listed.json()).toEqual({ signIns: [] });
  expect(await lookup('other.example.com')).toEqual({
    host: 'other.example.com',
    saved: false,
  });
  expect(await lookup(host, 'another-chat')).toEqual({ host, saved: false });

  const signIn = await lookup();
  expect(signIn).toEqual({
    saved: true,
    once: true,
    host,
    usernameSecret: expect.any(String),
    passwordSecret: expect.any(String),
  });
  const context = { host, sessionId };
  const resolve = (secretName: string) =>
    resolveDomSecretForInjection({ ...context, secretName });
  for (const mismatch of [
    { host: 'other.example.com' },
    { sessionId: 'another-chat' },
  ]) {
    expect(() =>
      resolveDomSecretForInjection({
        ...context,
        ...mismatch,
        secretName: signIn.passwordSecret,
      }),
    ).toThrow(/unavailable/);
  }
  expect(() =>
    resolveStoredSecretForInjection({
      ...context,
      sinkKind: 'http',
      secretName: signIn.passwordSecret,
    }),
  ).toThrow(/unavailable/);
  // A username-only first page leaves the password available for the next page.
  expect(resolve(signIn.usernameSecret)).toBe(username);
  expect((await lookup()).passwordSecret).toBe(signIn.passwordSecret);
  const injected = response();
  await handleApiSecretInject(
    request({ ...context, sinkKind: 'dom', secretName: signIn.passwordSecret }),
    injected.res,
  );
  expect(injected.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  expect(injected.json()).toEqual({
    ok: true,
    secretName: signIn.passwordSecret,
    value: password,
  });
  expect(await lookup()).toEqual({ host, saved: false });
  expect(() => resolve(signIn.passwordSecret)).toThrow(/unavailable/);
  expect(() => resolve(signIn.usernameSecret)).toThrow(/unavailable/);
  expect(JSON.stringify(vi.mocked(recordAuditEvent).mock.calls)).not.toMatch(
    /synthetic-password|user@example.com/,
  );
  expect(withResolvedSecretLeakRules(sessionId, emptyRules).rules).toHaveLength(
    2,
  );
  vi.advanceTimersByTime(ONE_TIME_SIGN_IN_TTL_MS);
  expect(withResolvedSecretLeakRules(sessionId, emptyRules).rules).toEqual([]);
});

test('a replacement invalidates stale handles and unused credentials expire', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  await provide();
  const old = await lookup();
  await provide();
  const replacement = await lookup();
  expect(replacement.passwordSecret).not.toBe(old.passwordSecret);
  expect(() =>
    resolveDomSecretForInjection({
      host,
      sessionId,
      secretName: old.passwordSecret,
    }),
  ).toThrow(/unavailable/);
  vi.advanceTimersByTime(ONE_TIME_SIGN_IN_TTL_MS);
  expect(await lookup()).toEqual({ host, saved: false });
});

test('the managed browser fills once through its HTTPS locator', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  await provide();
  const signIn = await lookup();
  const evaluate = vi.fn(async () => {});
  const locator = vi.fn(() => ({ evaluate, fill: vi.fn() }));
  const url = vi.fn(() => `http://${host}/sign-in`);
  const page = { url, locator, fill: vi.fn() };
  const ref = { source: 'store', id: signIn.passwordSecret } as const;
  const fill = () =>
    fillBrowserField(page, '#password', ref, undefined, {
      sessionId,
      agentId: 'hy',
      auditRunId: 'test-run',
      skillName: 'browser',
    });

  await expect(fill()).rejects.toThrow(/HTTPS/);
  url.mockReturnValue('https://other.example.com/sign-in');
  await expect(fill()).rejects.toThrow(/unavailable/);
  expect(evaluate).not.toHaveBeenCalled();
  url.mockReturnValue(`https://${host}/sign-in`);
  await fill();
  expect(locator).toHaveBeenCalledWith('#password');
  expect(evaluate).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
    origin: `https://${host}`,
    value: password,
  });
  expect(page.fill).not.toHaveBeenCalled();
  await expect(fill()).rejects.toThrow(/unavailable/);
});
