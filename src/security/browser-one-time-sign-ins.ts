/**
 * A one-time sign-in is held in gateway memory for one chat and exact host.
 * Resolving its password removes the whole entry. Saved sign-ins and their
 * encrypted store are managed separately in browser-sign-ins.ts.
 */
import { randomBytes } from 'node:crypto';
import { readString } from '@hybridclaw/shared/primitive-values';
import {
  type BrowserSignIn,
  normalizeBrowserSignInHost,
} from './browser-sign-ins.js';

const PREFIX = 'ONCE_SIGNIN_';
// A short window for the chat to resume and complete a multi-step login.
export const ONE_TIME_SIGN_IN_TTL_MS = 10 * 60_000;

type HeldSignIn = BrowserSignIn & {
  password: string;
  username: string;
  expiresAt: number;
  timer: NodeJS.Timeout;
};

const pending = new Map<string, HeldSignIn>();

function signInKey(host: string, sessionId: unknown): string | null {
  if (typeof sessionId !== 'string') return null;
  const session = sessionId.trim();
  return host && session && session.length <= 512 && !session.includes('\0')
    ? `${host}\0${session}`
    : null;
}

function forget(key: string, signIn: HeldSignIn): void {
  clearTimeout(signIn.timer);
  pending.delete(key);
}

function liveSignIn(key: string): HeldSignIn | undefined {
  const signIn = pending.get(key);
  if (!signIn || signIn.expiresAt > Date.now()) return signIn;
  forget(key, signIn);
  return undefined;
}

export function isOneTimeSignInSecretName(name: string): boolean {
  return name.startsWith(PREFIX);
}

export function holdOneTimeBrowserSignIn(params: {
  host: unknown;
  sessionId: unknown;
  username?: unknown;
  password: unknown;
}): BrowserSignIn {
  const host = normalizeBrowserSignInHost(params.host);
  const key = signInKey(host, params.sessionId);
  if (!key) throw new Error('Expected a hostname and a chat session.');
  const password = params.password;
  if (typeof password !== 'string' || !password.trim()) {
    throw new Error('Expected a password.');
  }
  const username = readString(params.username);
  const previous = pending.get(key);
  if (previous) forget(key, previous);
  const base = PREFIX + randomBytes(16).toString('hex').toUpperCase();
  const names = {
    host,
    passwordSecret: `${base}_PASSWORD`,
    ...(username ? { usernameSecret: `${base}_USERNAME` } : {}),
  };
  const timer = setTimeout(() => pending.delete(key), ONE_TIME_SIGN_IN_TTL_MS);
  timer.unref();
  pending.set(key, {
    ...names,
    password,
    username,
    expiresAt: Date.now() + ONE_TIME_SIGN_IN_TTL_MS,
    timer,
  });
  return names;
}

export function findOneTimeBrowserSignIn(
  host: string,
  sessionId: unknown,
): BrowserSignIn | null {
  const key = signInKey(host, sessionId);
  const signIn = key ? liveSignIn(key) : undefined;
  if (!signIn) return null;
  const { passwordSecret, usernameSecret } = signIn;
  return {
    host,
    passwordSecret,
    ...(usernameSecret ? { usernameSecret } : {}),
  };
}

export function resolveOneTimeBrowserSignInSecret(params: {
  name: string;
  host?: string;
  sessionId?: string;
}): string | null {
  const host = normalizeBrowserSignInHost(params.host);
  const key = signInKey(host, params.sessionId);
  if (!key) return null;
  const signIn = liveSignIn(key);
  if (!signIn) return null;
  // A username-first form can continue on a second page at the same host.
  if (params.name === signIn.usernameSecret) return signIn.username;
  if (params.name !== signIn.passwordSecret) return null;
  forget(key, signIn);
  return signIn.password;
}
