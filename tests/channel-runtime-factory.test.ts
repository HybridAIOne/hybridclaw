import { afterEach, expect, test, vi } from 'vitest';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function importFreshRuntimeFactory() {
  vi.resetModules();
  const registerChannel = vi.fn();
  vi.doMock('../src/channels/channel-registry.js', () => ({
    registerChannel,
  }));

  const channelModule = await import('../src/channels/channel.js');
  const runtimeFactoryModule = await import(
    '../src/channels/channel-runtime-factory.js'
  );

  return {
    ...channelModule,
    ...runtimeFactoryModule,
    registerChannel,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('../src/channels/channel-registry.js');
  vi.resetModules();
});

test('shutdown invalidates init before runtime side effects begin', async () => {
  const { EMAIL_CAPABILITIES, createChannelRuntime, registerChannel } =
    await importFreshRuntimeFactory();
  const resolveConfigGate = createDeferred<void>();
  const start = vi.fn(async ({ config }: { config: { address: string } }) => {
    expect(config.address).toBe('ops@example.com');
  });

  const runtime = createChannelRuntime<void>()({
    kind: 'email',
    capabilities: EMAIL_CAPABILITIES,
    resolveConfig: async () => {
      await resolveConfigGate.promise;
      return { address: 'ops@example.com' };
    },
    resolveRegistration: (config) => config.address,
    start,
  });

  const initPromise = runtime.init(undefined);
  await runtime.shutdown();
  resolveConfigGate.resolve();
  await initPromise;

  expect(registerChannel).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

test('shutdown prevents a late init completion from sticking', async () => {
  const { EMAIL_CAPABILITIES, createChannelRuntime, registerChannel } =
    await importFreshRuntimeFactory();
  const startEntered = createDeferred<void>();
  const releaseFirstStart = createDeferred<void>();
  const cleanup = vi.fn(async () => {});
  const start = vi.fn(async () => {});
  start.mockImplementationOnce(async () => {
    startEntered.resolve();
    await releaseFirstStart.promise;
  });

  const runtime = createChannelRuntime<void>()({
    kind: 'email',
    capabilities: EMAIL_CAPABILITIES,
    start,
    cleanup,
  });

  const firstInit = runtime.init(undefined);
  await startEntered.promise;
  await runtime.shutdown();
  releaseFirstStart.resolve();
  await firstInit;
  await runtime.init(undefined);

  expect(start).toHaveBeenCalledTimes(2);
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(registerChannel).toHaveBeenCalledTimes(2);
});

test('a superseded init cleans up only its own instance, never the next one', async () => {
  const { EMAIL_CAPABILITIES, createChannelRuntime } =
    await importFreshRuntimeFactory();
  const firstStartEntered = createDeferred<void>();
  const releaseFirstStart = createDeferred<void>();
  // Mirrors the Slack runtime: the instance lives in a module global and
  // cleanup tears down whatever instance is there.
  let activeInstance: string | null = null;
  let starts = 0;
  const start = vi.fn(async () => {
    starts += 1;
    const instance = `instance-${starts}`;
    activeInstance = instance;
    if (starts === 1) {
      firstStartEntered.resolve();
      await releaseFirstStart.promise;
    }
  });
  const cleanup = vi.fn(async () => {
    activeInstance = null;
  });

  const runtime = createChannelRuntime<void>()({
    kind: 'email',
    capabilities: EMAIL_CAPABILITIES,
    start,
    cleanup,
  });

  const staleInit = runtime.init(undefined);
  await firstStartEntered.promise;
  await runtime.shutdown();
  const freshInit = runtime.init(undefined);
  releaseFirstStart.resolve();
  await Promise.all([staleInit, freshInit]);

  expect(start).toHaveBeenCalledTimes(2);
  expect(activeInstance).toBe('instance-2');
  await runtime.init(undefined);
  expect(start).toHaveBeenCalledTimes(2);
});

test('shutdown aborts the signal handed to the init it supersedes', async () => {
  const { EMAIL_CAPABILITIES, createChannelRuntime } =
    await importFreshRuntimeFactory();
  const signals: AbortSignal[] = [];
  const runtime = createChannelRuntime<void>()({
    kind: 'email',
    capabilities: EMAIL_CAPABILITIES,
    start: async ({ signal }) => {
      signals.push(signal);
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      });
    },
  });

  const initPromise = runtime.init(undefined);
  await vi.waitFor(() => expect(signals).toHaveLength(1));
  await runtime.shutdown();

  expect(signals[0]?.aborted).toBe(true);
  await expect(initPromise).resolves.toBeUndefined();
});
