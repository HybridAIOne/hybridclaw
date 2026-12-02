/**
 * Channel runtime lifecycle — one start/stop state machine shared by the
 * module-global channel runtimes (Slack, email, iMessage, Telegram, plugin
 * channels).
 *
 * Starts and stops never overlap: an init waits for the previous shutdown,
 * including a superseded init that is still finishing. That keeps `cleanup`
 * scoped to the instance its init created, because the runtimes keep their
 * instance in module globals and a cleanup tears down whatever is there.
 *
 * Each init gets its own AbortSignal, aborted when a shutdown supersedes it,
 * so long-running starts (polling loops, API probes) stop on their own signal
 * instead of a module variable that the next init replaces.
 */
import type { ChannelInfo, ChannelKind } from './channel.js';
import { registerChannel } from './channel-registry.js';

type MaybePromise<T> = T | Promise<T>;
type Registration = string | null | undefined;
type BaseRuntimeOptions = {
  kind: ChannelKind;
  capabilities: ChannelInfo['capabilities'];
  cleanup?: () => MaybePromise<void>;
};
type RuntimeOptionsWithoutConfig<Handler> = BaseRuntimeOptions & {
  resolveConfig?: undefined;
  resolveRegistration?: () => MaybePromise<Registration>;
  start: (params: {
    handler: Handler;
    signal: AbortSignal;
  }) => MaybePromise<void>;
};
type RuntimeOptionsWithConfig<Handler, Config> = BaseRuntimeOptions & {
  resolveConfig: () => MaybePromise<Config>;
  resolveRegistration?: (config: Config) => MaybePromise<Registration>;
  start: (params: {
    handler: Handler;
    config: Config;
    signal: AbortSignal;
  }) => MaybePromise<void>;
};
type RuntimeOptions<Handler, Config = never> =
  | RuntimeOptionsWithoutConfig<Handler>
  | RuntimeOptionsWithConfig<Handler, Config>;
type RuntimeLifecycle<Handler> = {
  init: (handler: Handler) => Promise<void>;
  shutdown: () => Promise<void>;
};

// `done` of a stopping state never rejects; it only orders the next init.
type LifecycleState =
  | { phase: 'idle' }
  | { phase: 'starting'; controller: AbortController; done: Promise<void> }
  | { phase: 'running'; controller: AbortController }
  | { phase: 'stopping'; done: Promise<void> };

function registerResolvedChannel(
  kind: ChannelKind,
  capabilities: ChannelInfo['capabilities'],
  registration: Registration,
): void {
  registerChannel({
    kind,
    id: registration?.trim() || kind,
    capabilities,
  });
}

function hasResolvedConfig<Handler, Config>(
  options: RuntimeOptions<Handler, Config>,
): options is RuntimeOptionsWithConfig<Handler, Config> {
  return typeof options.resolveConfig === 'function';
}

export function createChannelRuntime<Handler = void>() {
  return <Config = never>(
    options: RuntimeOptions<Handler, Config>,
  ): RuntimeLifecycle<Handler> => {
    let state: LifecycleState = { phase: 'idle' };

    const startInstance = async (
      handler: Handler,
      signal: AbortSignal,
    ): Promise<void> => {
      if (hasResolvedConfig(options)) {
        const config = await options.resolveConfig();
        if (signal.aborted) return;
        const registration = await options.resolveRegistration?.(config);
        if (signal.aborted) return;
        registerResolvedChannel(
          options.kind,
          options.capabilities,
          registration,
        );
        await options.start({ handler, config, signal });
      } else {
        const registration = await options.resolveRegistration?.();
        if (signal.aborted) return;
        registerResolvedChannel(
          options.kind,
          options.capabilities,
          registration,
        );
        await options.start({ handler, signal });
      }
    };

    const init = (handler: Handler): Promise<void> => {
      if (state.phase === 'running') return Promise.resolve();
      if (state.phase === 'starting') return state.done;
      const previous = state.phase === 'stopping' ? state.done : undefined;
      const controller = new AbortController();
      const isCurrent = () =>
        state.phase === 'starting' && state.controller === controller;
      const done = (async () => {
        await previous;
        if (controller.signal.aborted) return;
        try {
          await startInstance(handler, controller.signal);
        } catch (error) {
          if (isCurrent()) state = { phase: 'idle' };
          // A start that a shutdown superseded is not a failure to report.
          if (controller.signal.aborted) return;
          throw error;
        }
        if (!isCurrent()) {
          // Superseded after starting: this instance is the only one, since
          // the next init waits for this promise, so cleanup tears down ours.
          await options.cleanup?.();
          return;
        }
        state = { phase: 'running', controller };
      })();
      state = { phase: 'starting', controller, done };
      return done;
    };

    const shutdown = async (): Promise<void> => {
      const superseded =
        state.phase === 'starting' || state.phase === 'stopping'
          ? state.done
          : undefined;
      if (state.phase === 'starting' || state.phase === 'running') {
        state.controller.abort();
      }
      const cleanup = (async () => options.cleanup?.())();
      const done = Promise.allSettled([cleanup, superseded]).then(() => {
        if (state.phase === 'stopping' && state.done === done) {
          state = { phase: 'idle' };
        }
      });
      state = { phase: 'stopping', done };
      await cleanup;
    };

    return { init, shutdown };
  };
}
