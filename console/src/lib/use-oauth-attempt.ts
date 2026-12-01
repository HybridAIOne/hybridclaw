/**
 * One browser OAuth login attempt at a time: `idle → starting → waiting → idle`.
 *
 * Each attempt owns an AbortController. Cancelling, starting another attempt,
 * or unmounting aborts the poll, and an aborted attempt never writes state or
 * reports a result, so a stale poll cannot flip the UI after the user moved on.
 * The attempt is keyed (connector id, MCP server name) so only the matching
 * panel shows "waiting" and the login link.
 *
 * NOT the gateway's OAuth flow store; this only tracks what the page is
 * waiting for. The gateway still finishes a login the page stopped watching.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export type OAuthAttemptState<K extends string> =
  | { status: 'idle' }
  | { status: 'starting'; key: K }
  | { status: 'waiting'; key: K; authUrl: string };

export type OAuthAttemptResult<R> =
  | { outcome: 'done'; value: R }
  | { outcome: 'failed'; error: unknown }
  | { outcome: 'cancelled' };

export interface OAuthAttemptContext {
  signal: AbortSignal;
  /** Moves the attempt to `waiting` and exposes the login link. */
  showAuthUrl: (authUrl: string) => void;
}

export const OAUTH_POLL_INTERVAL_MS = 2_000;

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Polls `check` until it returns true, the authorization expires, or
 * `timeoutMs` passes; throws on timeout and rejects as soon as `signal` aborts.
 */
export async function pollOAuthUntil(params: {
  signal: AbortSignal;
  expiresAt: number;
  timeoutMs: number;
  check: () => Promise<boolean>;
}): Promise<void> {
  const { signal, expiresAt, timeoutMs, check } = params;
  const deadline =
    Date.now() +
    Math.max(
      OAUTH_POLL_INTERVAL_MS,
      Math.min(timeoutMs, expiresAt - Date.now()),
    );
  while (Date.now() < deadline) {
    await abortableSleep(OAUTH_POLL_INTERVAL_MS, signal);
    if (await check()) return;
  }
  throw new Error(
    'Timed out waiting for authorization. Complete the login in the opened tab and try again.',
  );
}

export function useOAuthAttempt<K extends string>() {
  const [state, setState] = useState<OAuthAttemptState<K>>({
    status: 'idle',
  });
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setState({ status: 'idle' });
  }, []);

  const run = useCallback(
    async <R>(
      key: K,
      body: (context: OAuthAttemptContext) => Promise<R>,
    ): Promise<OAuthAttemptResult<R>> => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const isCurrent = () =>
        controllerRef.current === controller && !controller.signal.aborted;
      setState({ status: 'starting', key });
      try {
        const value = await body({
          signal: controller.signal,
          showAuthUrl: (authUrl) => {
            if (isCurrent()) setState({ status: 'waiting', key, authUrl });
          },
        });
        return isCurrent()
          ? { outcome: 'done', value }
          : { outcome: 'cancelled' };
      } catch (error) {
        return isCurrent()
          ? { outcome: 'failed', error }
          : { outcome: 'cancelled' };
      } finally {
        if (isCurrent()) {
          controllerRef.current = null;
          setState({ status: 'idle' });
        }
      }
    },
    [],
  );

  return { state, run, cancel };
}
