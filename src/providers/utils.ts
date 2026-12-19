/**
 * Shared provider discovery keeps failed initial lookups retryable.
 * Once populated, catalogs retain their cached fallback and background refresh
 * behavior. Unlike provider clients, these helpers choose no models or credentials.
 */
import { logger } from '../logger.js';

import { isRecord } from '../utils/type-guards.js';

export { normalizeBaseUrl } from '@hybridclaw/shared/base-url';
export { isRecord };

/** Entries of a model-list response: a bare array, `{ data }` or `{ models }`. */
export function readModelListEntries(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload)) {
    if (Array.isArray(payload.data)) return payload.data;
    if (Array.isArray(payload.models)) return payload.models;
  }
  return [];
}

function readBooleanVisionCapability(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (isRecord(value) && typeof value.supported === 'boolean') {
    return value.supported;
  }
  return null;
}

function arrayIncludesImageInput(value: unknown): boolean | null {
  if (!Array.isArray(value)) return null;
  return value.some(
    (item) => typeof item === 'string' && /^(image|vision)$/i.test(item),
  );
}

export function readModelVisionCapability(
  entry: Record<string, unknown>,
): boolean | null {
  const capabilities = isRecord(entry.capabilities) ? entry.capabilities : null;
  if (capabilities) {
    const explicit =
      readBooleanVisionCapability(capabilities.vision) ??
      readBooleanVisionCapability(capabilities.image);
    if (explicit != null) return explicit;
  }
  if (Array.isArray(entry.capabilities)) {
    return entry.capabilities.some(
      (cap: unknown) => typeof cap === 'string' && /vision|image/i.test(cap),
    );
  }

  const architecture = isRecord(entry.architecture) ? entry.architecture : null;
  if (isRecord(entry.modalities)) {
    const vision = readBooleanVisionCapability(entry.modalities.vision);
    if (vision != null) return vision;
  }
  const modality = String(architecture?.modality || '').toLowerCase();
  if (modality) {
    const inputSide = modality.includes('->')
      ? (modality.split('->').at(0) ?? '')
      : modality;
    return inputSide.includes('image');
  }

  return (
    arrayIncludesImageInput(architecture?.input_modalities) ??
    arrayIncludesImageInput(entry.input_modalities) ??
    arrayIncludesImageInput(entry.inputModalities) ??
    arrayIncludesImageInput(entry.modalities)
  );
}

interface DiscoveryStoreStateUpdate<T> {
  _tag: 'update';
  state: T;
  skipCache?: boolean;
}

type DiscoveryStoreOnErrorResult<T> = T | DiscoveryStoreStateUpdate<T>;

function isDiscoveryStoreStateUpdate<T>(
  value: DiscoveryStoreOnErrorResult<T>,
): value is DiscoveryStoreStateUpdate<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _tag?: unknown })._tag === 'update'
  );
}

export function createDiscoveryStore<T>(initialState: T, ttlMs = 3_600_000) {
  let state = initialState;
  let discoveredAtMs = 0;
  let discoveryInFlight: Promise<T> | null = null;

  const replaceState = (nextState: T, opts?: { skipCache?: boolean }) => {
    state = nextState;
    discoveredAtMs = opts?.skipCache ? 0 : Date.now();
  };

  const discover = async (
    fetchFreshState: () => Promise<T>,
    opts?: {
      force?: boolean;
      onError?: (
        err: unknown,
        staleState: T,
      ) =>
        | DiscoveryStoreOnErrorResult<T>
        | Promise<DiscoveryStoreOnErrorResult<T>>;
    },
  ): Promise<T> => {
    const hasCache = discoveredAtMs > 0;
    if (!opts?.force && hasCache && Date.now() - discoveredAtMs < ttlMs) {
      return state;
    }
    // Stale-while-revalidate (turn-latency audit, 2026-10-01): an expired
    // cache answers now and refreshes in the background, so a chat turn never
    // waits on a catalog fetch. Only an empty store or a forced call waits.
    const waitForFresh = opts?.force === true || !hasCache;
    if (discoveryInFlight) return waitForFresh ? discoveryInFlight : state;
    const staleState = state;
    const refresh = (async () => {
      try {
        const nextState = await fetchFreshState();
        replaceState(nextState);
        return state;
      } catch (err) {
        if (!opts?.onError) return staleState;
        const fallback = await opts.onError(err, staleState);
        if (isDiscoveryStoreStateUpdate(fallback)) {
          replaceState(fallback.state, {
            skipCache: fallback.skipCache ?? !hasCache,
          });
        } else {
          replaceState(fallback, { skipCache: !hasCache });
        }
        return state;
      } finally {
        discoveryInFlight = null;
      }
    })();
    discoveryInFlight = refresh;
    if (waitForFresh) return refresh;
    // onError reports fetch failures; this only catches a throwing onError,
    // which has no caller left to reach.
    refresh.catch((err) => {
      logger.warn({ err }, 'Background model discovery refresh failed');
    });
    return state;
  };

  return { getState: () => state, replaceState, discover };
}
