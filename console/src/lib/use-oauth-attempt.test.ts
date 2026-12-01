import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pollOAuthUntil, useOAuthAttempt } from './use-oauth-attempt';

describe('useOAuthAttempt', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function pollForever(signal: AbortSignal, check = vi.fn(async () => false)) {
    return pollOAuthUntil({
      signal,
      expiresAt: Date.now() + 600_000,
      timeoutMs: 600_000,
      check,
    });
  }

  it('moves idle → starting → waiting and back to idle on cancel', async () => {
    const { result } = renderHook(() => useOAuthAttempt<string>());
    const check = vi.fn(async () => false);
    let outcome: Promise<unknown> = Promise.resolve();

    act(() => {
      outcome = result.current.run(
        'linear',
        async ({ signal, showAuthUrl }) => {
          showAuthUrl('https://auth.example.com/authorize');
          await pollForever(signal, check);
        },
      );
    });
    expect(result.current.state).toEqual({
      status: 'waiting',
      key: 'linear',
      authUrl: 'https://auth.example.com/authorize',
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(check).toHaveBeenCalledTimes(1);

    act(() => result.current.cancel());
    await expect(outcome).resolves.toEqual({ outcome: 'cancelled' });
    expect(result.current.state).toEqual({ status: 'idle' });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('aborts the running poll on unmount', async () => {
    const { result, unmount } = renderHook(() => useOAuthAttempt<string>());
    const check = vi.fn(async () => false);
    let outcome: Promise<unknown> = Promise.resolve();

    act(() => {
      outcome = result.current.run('google', ({ signal }) =>
        pollForever(signal, check),
      );
    });
    unmount();

    await expect(outcome).resolves.toEqual({ outcome: 'cancelled' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(check).not.toHaveBeenCalled();
  });

  it('reports a superseded attempt as cancelled and keeps the new one', async () => {
    const { result } = renderHook(() => useOAuthAttempt<string>());
    let first: Promise<unknown> = Promise.resolve();

    act(() => {
      first = result.current.run('alpha', ({ signal }) => pollForever(signal));
    });
    act(() => {
      void result.current.run('beta', ({ signal }) => pollForever(signal));
    });

    await expect(first).resolves.toEqual({ outcome: 'cancelled' });
    expect(result.current.state).toEqual({ status: 'starting', key: 'beta' });
    act(() => result.current.cancel());
  });
});
