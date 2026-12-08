/**
 * Abortable delay for the gateway and the container.
 *
 * Resolves after `ms`, or as soon as `signal` aborts; it never rejects. A
 * caller that must stop on abort checks `signal.aborted` afterwards.
 */
export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  const waitMs = Math.max(0, Math.floor(ms));
  if (waitMs <= 0 || signal?.aborted) return;
  await new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, waitMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
