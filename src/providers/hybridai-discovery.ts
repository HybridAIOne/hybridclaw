/**
 * HybridAI catalog metadata preserves advertised destination contracts by exact ID.
 * Legacy zone labels remain display metadata; a contract additionally binds the
 * transport and requires server acknowledgement. Neither proves operator claims.
 */

import type { ReasoningEffort } from '@hybridclaw/contracts/reasoning-effort';
import { errorMessage } from '@hybridclaw/shared/errors';
import {
  type HybridAIDestination,
  parseHybridAIDestination,
} from '@hybridclaw/shared/hybridai-destination';
import { normalizeReasoningEfforts } from '@hybridclaw/shared/reasoning-effort';
import { getHybridAIApiKey } from '../auth/hybridai-auth.js';
import {
  HYBRIDAI_BASE_URL,
  MissingRequiredEnvVarError,
} from '../config/config.js';
import { logger } from '../logger.js';
import { parsePositiveInteger } from '../utils/number-normalization.js';
import { MODEL_METADATA_USD_TO_EUR } from './model-metadata.js';
import {
  formatHybridAIModelForCatalog,
  stripHybridAIModelPrefix,
} from './model-names.js';
import {
  type ModelRoutingZone,
  normalizeModelRoutingZone,
} from './model-routing.js';
import { type ModelLifecycle, readListedModelStatus } from './model-status.js';
import {
  type DiscoveredModelPricingUsdPerToken,
  readDiscoveredModelPricingUsdPerToken,
} from './pricing-discovery.js';
import { createDiscoveryStore, isRecord, normalizeBaseUrl } from './utils.js';

const HYBRIDAI_DISCOVERY_PATHS = ['/models', '/v1/models'] as const;
const HYBRIDAI_ERROR_MESSAGE_MAX_CHARS = 200;
const HYBRIDAI_PROVIDER_FAMILY_PREFIXES = new Set([
  'anthropic',
  'huggingface',
  'mistral',
]);

function normalizeHybridAIProviderFamily(value: unknown): string | null {
  const normalized = String(value || '')
    .trim()
    .toLowerCase();
  if (!normalized || !HYBRIDAI_PROVIDER_FAMILY_PREFIXES.has(normalized)) {
    return null;
  }
  return normalized;
}

function readHybridAIProviderFamily(
  entry: Record<string, unknown>,
): string | null {
  return (
    normalizeHybridAIProviderFamily(entry.provider) ||
    normalizeHybridAIProviderFamily(entry.owned_by) ||
    normalizeHybridAIProviderFamily(entry.vendor) ||
    normalizeHybridAIProviderFamily(entry.family)
  );
}

function normalizeHybridAIModelName(
  modelId: string,
  providerFamily?: string | null,
): string {
  const normalizedModelId = String(modelId || '').trim();
  if (!normalizedModelId) return '';
  if (normalizedModelId.includes('/')) {
    return formatHybridAIModelForCatalog(normalizedModelId);
  }
  if (providerFamily) {
    return formatHybridAIModelForCatalog(
      `${providerFamily}/${normalizedModelId}`,
    );
  }
  return formatHybridAIModelForCatalog(normalizedModelId);
}

function readModelId(entry: Record<string, unknown>): string {
  return normalizeHybridAIModelName(
    typeof entry.id === 'string' ? entry.id : '',
    readHybridAIProviderFamily(entry),
  );
}

function readHybridAIContextWindow(
  entry: Record<string, unknown>,
): number | null {
  return parsePositiveInteger(entry.context_length);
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

function readHybridAIVisionCapability(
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
  const modality = String(architecture?.modality || '').toLowerCase();
  if (modality) {
    const inputSide = modality.includes('->')
      ? (modality.split('->').at(0) ?? '')
      : modality;
    return inputSide.includes('image');
  }

  return (
    arrayIncludesImageInput(entry.input_modalities) ??
    arrayIncludesImageInput(entry.inputModalities) ??
    arrayIncludesImageInput(entry.modalities)
  );
}

function readHybridAIErrorMessage(payload: unknown): string | null {
  if (typeof payload === 'string' && payload.trim()) {
    return sanitizeHybridAIErrorMessage(payload);
  }
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const record = payload as Record<string, unknown>;
  if (typeof record.message === 'string' && record.message.trim()) {
    return sanitizeHybridAIErrorMessage(record.message);
  }
  if (typeof record.error === 'string' && record.error.trim()) {
    return sanitizeHybridAIErrorMessage(record.error);
  }

  const nested = record.error;
  if (!nested || typeof nested !== 'object') {
    return null;
  }
  const nestedRecord = nested as Record<string, unknown>;
  if (typeof nestedRecord.message === 'string' && nestedRecord.message.trim()) {
    return sanitizeHybridAIErrorMessage(nestedRecord.message);
  }
  return null;
}

function sanitizeHybridAIErrorMessage(value: string): string {
  const withoutControls = [...value]
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : char;
    })
    .join('');
  const sanitized = withoutControls.replace(/\s+/g, ' ').trim();
  if (sanitized.length <= HYBRIDAI_ERROR_MESSAGE_MAX_CHARS) {
    return sanitized;
  }
  return `${sanitized.slice(0, HYBRIDAI_ERROR_MESSAGE_MAX_CHARS - 3)}...`;
}

async function readHybridAIErrorResponse(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  if (!text) return `HTTP ${response.status}`;
  try {
    return (
      readHybridAIErrorMessage(JSON.parse(text) as unknown) ||
      `HTTP ${response.status}`
    );
  } catch {
    return sanitizeHybridAIErrorMessage(text) || `HTTP ${response.status}`;
  }
}

function getDiscoveryEntries(payload: unknown): unknown[] {
  // Observed HybridAI discovery responses in
  // tests/model-catalog.test.ts and tests/gateway-status.test.ts use
  // `{ data: [...] }`. Keep the bare-array and `{ models: [...] }` branches as
  // compatibility shims for older or self-hosted deployments that may not wrap
  // entries the same way.
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload.data)) return payload.data;
  if (isRecord(payload) && Array.isArray(payload.models)) return payload.models;
  return [];
}

interface HybridAIModelKeyLookup {
  byExactUpstream: Map<string, string | null>;
  byTail: Map<string, string | null>;
}

function recordHybridAIModelLookupEntry(
  lookup: Map<string, string | null>,
  alias: string,
  modelKey: string,
): void {
  const normalizedAlias = alias.toLowerCase();
  if (!normalizedAlias) return;
  const existing = lookup.get(normalizedAlias);
  if (existing === undefined) {
    lookup.set(normalizedAlias, modelKey);
    return;
  }
  if (existing !== modelKey) {
    lookup.set(normalizedAlias, null);
  }
}

function buildHybridAIModelKeyLookup(
  modelKeys: Iterable<string>,
): HybridAIModelKeyLookup {
  const byExactUpstream = new Map<string, string | null>();
  const byTail = new Map<string, string | null>();
  for (const modelKey of modelKeys) {
    const upstream = stripHybridAIModelPrefix(modelKey);
    recordHybridAIModelLookupEntry(byExactUpstream, upstream, modelKey);
    const tail = upstream.split('/').at(-1) ?? '';
    recordHybridAIModelLookupEntry(byTail, tail, modelKey);
  }
  return { byExactUpstream, byTail };
}

function resolveCachedHybridAIModelKey(
  model: string,
  cachedValues: ReadonlyMap<string, unknown>,
  lookup: HybridAIModelKeyLookup,
): string {
  const requested = String(model || '').trim();
  const normalized = normalizeHybridAIModelName(requested);
  if (cachedValues.has(normalized)) return normalized;

  const requestedTail = requested.split('/').at(-1)?.toLowerCase() || '';
  if (!requestedTail) return normalized;

  const exactUpstreamMatch = lookup.byExactUpstream.get(
    requested.toLowerCase(),
  );
  const tailMatch = lookup.byTail.get(requestedTail);
  if (exactUpstreamMatch === null || tailMatch === null) {
    return normalized;
  }
  if (exactUpstreamMatch && tailMatch && exactUpstreamMatch !== tailMatch) {
    return normalized;
  }
  return exactUpstreamMatch ?? tailMatch ?? normalized;
}

export interface HybridAIDiscoveryStore {
  discoverModels: (opts?: { force?: boolean }) => Promise<string[]>;
  getModelNames: () => string[];
  hyUsesFreeModel: (model: string) => boolean;
  getLastError: () => string | null;
  getModelContextWindow: (model: string) => number | null;
  getModelMaxTokens: (model: string) => number | null;
  getModelVisionCapability: (model: string) => boolean | null;
  getModelDestination: (model: string) => HybridAIDestination | null;
  getModelZone: (model: string) => ModelRoutingZone | null;
  getModelPricingUsdPerToken: (
    model: string,
  ) => { input: number | null; output: number | null } | null;
  getModelFreeTier: (model: string) => boolean;
  getModelLifecycle: (model: string) => ModelLifecycle | null;
  getModelReasoningEfforts: (model: string) => ReasoningEffort[];
  getModelAdaptiveThinking: (model: string) => boolean;
}

interface HybridAIDiscoveryState {
  discoveredModelNames: string[];
  hyFreeOnly: Set<string>;
  contextWindowByModel: Map<string, number>;
  contextWindowModelKeyLookup: HybridAIModelKeyLookup;
  maxTokensByModel: Map<string, number>;
  maxTokensModelKeyLookup: HybridAIModelKeyLookup;
  visionCapabilityByModel: Map<string, boolean>;
  visionCapabilityModelKeyLookup: HybridAIModelKeyLookup;
  destinationByModel: Map<string, HybridAIDestination>;
  zoneByModel: Map<string, ModelRoutingZone>;
  zoneModelKeyLookup: HybridAIModelKeyLookup;
  pricingByModel: Map<string, DiscoveredModelPricingUsdPerToken>;
  pricingModelKeyLookup: HybridAIModelKeyLookup;
  freeTierByModel: Map<string, boolean>;
  freeTierModelKeyLookup: HybridAIModelKeyLookup;
  legacyModelByName: Map<string, ModelLifecycle>;
  legacyModelKeyLookup: HybridAIModelKeyLookup;
  reasoningEffortsByModel: Map<string, ReasoningEffort[]>;
  reasoningEffortsModelKeyLookup: HybridAIModelKeyLookup;
  adaptiveThinkingByModel: Map<string, boolean>;
  adaptiveThinkingModelKeyLookup: HybridAIModelKeyLookup;
}

const buildEmptyHybridAIDiscoveryState = (): HybridAIDiscoveryState => ({
  discoveredModelNames: [],
  hyFreeOnly: new Set(),
  contextWindowByModel: new Map(),
  contextWindowModelKeyLookup: buildHybridAIModelKeyLookup([]),
  maxTokensByModel: new Map(),
  maxTokensModelKeyLookup: buildHybridAIModelKeyLookup([]),
  visionCapabilityByModel: new Map(),
  visionCapabilityModelKeyLookup: buildHybridAIModelKeyLookup([]),
  destinationByModel: new Map(),
  zoneByModel: new Map(),
  zoneModelKeyLookup: buildHybridAIModelKeyLookup([]),
  pricingByModel: new Map(),
  pricingModelKeyLookup: buildHybridAIModelKeyLookup([]),
  freeTierByModel: new Map(),
  freeTierModelKeyLookup: buildHybridAIModelKeyLookup([]),
  legacyModelByName: new Map(),
  legacyModelKeyLookup: buildHybridAIModelKeyLookup([]),
  reasoningEffortsByModel: new Map(),
  reasoningEffortsModelKeyLookup: buildHybridAIModelKeyLookup([]),
  adaptiveThinkingByModel: new Map(),
  adaptiveThinkingModelKeyLookup: buildHybridAIModelKeyLookup([]),
});

// HybridAI lists `pricing` in OpenRouter's shape but in EUR per token, the
// price its wallet charges; the catalog keeps USD like every other provider.
function readHybridAIPricingUsdPerToken(
  entry: Record<string, unknown>,
): DiscoveredModelPricingUsdPerToken | null {
  const pricing = readDiscoveredModelPricingUsdPerToken(entry);
  if (!pricing) return null;
  const usd = <T extends number | null | undefined>(eur: T): T =>
    (typeof eur === 'number'
      ? eur * MODEL_METADATA_USD_TO_EUR.usdPerEur
      : eur) as T;
  return {
    input: usd(pricing.input),
    output: usd(pricing.output),
    ...(pricing.cacheRead !== undefined
      ? { cacheRead: usd(pricing.cacheRead) }
      : {}),
    ...(pricing.cacheWrite !== undefined
      ? { cacheWrite: usd(pricing.cacheWrite) }
      : {}),
  };
}

export function createHybridAIDiscoveryStore(): HybridAIDiscoveryStore {
  const discoveryStore = createDiscoveryStore(
    buildEmptyHybridAIDiscoveryState(),
  );
  let lastError: string | null = null;
  const contractedModels = new Set<string>();

  async function fetchHybridAIModels(
    apiKey: string,
  ): Promise<HybridAIDiscoveryState> {
    const baseUrl = normalizeBaseUrl(HYBRIDAI_BASE_URL);
    let response: Response | null = null;
    for (const path of HYBRIDAI_DISCOVERY_PATHS) {
      const candidate = await fetch(`${baseUrl}${path}`, {
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(5_000),
      });
      if (candidate.ok) {
        response = candidate;
        break;
      }
      if (candidate.status !== 404) {
        throw new Error(await readHybridAIErrorResponse(candidate));
      }
      response = candidate;
    }
    if (!response?.ok) {
      throw new Error(
        response ? await readHybridAIErrorResponse(response) : 'HTTP unknown',
      );
    }

    const payload = (await response.json()) as unknown;
    const discovered = new Set<string>();
    const hyFreeOnly = new Set<string>();
    const contextWindows = new Map<string, number>();
    const maxTokens = new Map<string, number>();
    const visionCapabilities = new Map<string, boolean>();
    const zones = new Map<string, ModelRoutingZone>();
    const destinations = new Map<string, HybridAIDestination>();
    const pricingByModel = new Map<string, DiscoveredModelPricingUsdPerToken>();
    const freeTierByModel = new Map<string, boolean>();
    const legacy = new Map<string, ModelLifecycle>();
    const reasoningEffortsByModel = new Map<string, ReasoningEffort[]>();
    const adaptiveThinkingByModel = new Map<string, boolean>();

    for (const entry of getDiscoveryEntries(payload)) {
      if (!isRecord(entry)) continue;
      const normalized = readModelId(entry);
      if (!normalized) continue;
      const status = readListedModelStatus(entry);
      if (status === 'retired') continue;
      if (status.status === 'legacy') legacy.set(normalized, status);
      discovered.add(normalized);
      if (entry.hy_free_only === true) hyFreeOnly.add(normalized);
      const contextWindow = readHybridAIContextWindow(entry);
      if (contextWindow != null) {
        contextWindows.set(normalized, contextWindow);
      }
      const modelMaxTokens =
        parsePositiveInteger(entry.maxTokens) ??
        parsePositiveInteger(entry.max_tokens) ??
        parsePositiveInteger(entry.maxOutputTokens) ??
        parsePositiveInteger(entry.max_output_tokens) ??
        parsePositiveInteger(entry.maxCompletionTokens) ??
        parsePositiveInteger(entry.max_completion_tokens);
      if (modelMaxTokens != null) {
        maxTokens.set(normalized, modelMaxTokens);
      }
      const visionCapability = readHybridAIVisionCapability(entry);
      if (visionCapability != null) {
        visionCapabilities.set(normalized, visionCapability);
      }
      const destination = parseHybridAIDestination(entry.destination, baseUrl);
      if (destination) {
        if (
          entry.zone !== undefined &&
          destination.zone !== normalizeModelRoutingZone(entry.zone)
        ) {
          throw new Error(
            'HybridAI model zone conflicts with its destination contract',
          );
        }
        destinations.set(normalized, destination);
        contractedModels.add(normalized);
      }
      zones.set(
        normalized,
        destination?.zone ?? normalizeModelRoutingZone(entry.zone),
      );
      const pricing = readHybridAIPricingUsdPerToken(entry);
      if (pricing) {
        pricingByModel.set(normalized, pricing);
      }
      // The wallet never pays for a free-tier model, whatever its price.
      if (entry.free_tier === true) freeTierByModel.set(normalized, true);
      const reasoningEfforts = normalizeReasoningEfforts(
        entry.reasoning_efforts,
      );
      if (reasoningEfforts.length > 0) {
        reasoningEffortsByModel.set(normalized, reasoningEfforts);
      }
      if (entry.adaptive_thinking === true) {
        adaptiveThinkingByModel.set(normalized, true);
      }
    }

    const discoveredKeys = new Map([...discovered].map((name) => [name, name]));
    const discoveredLookup = buildHybridAIModelKeyLookup(discovered);
    for (const [model, lifecycle] of legacy) {
      if (!lifecycle.replacement) continue;
      legacy.set(model, {
        ...lifecycle,
        replacement: resolveCachedHybridAIModelKey(
          lifecycle.replacement,
          discoveredKeys,
          discoveredLookup,
        ),
      });
    }

    lastError = null;
    return {
      discoveredModelNames: [...discovered],
      hyFreeOnly,
      contextWindowByModel: contextWindows,
      contextWindowModelKeyLookup: buildHybridAIModelKeyLookup(
        contextWindows.keys(),
      ),
      maxTokensByModel: maxTokens,
      maxTokensModelKeyLookup: buildHybridAIModelKeyLookup(maxTokens.keys()),
      visionCapabilityByModel: visionCapabilities,
      visionCapabilityModelKeyLookup: buildHybridAIModelKeyLookup(
        visionCapabilities.keys(),
      ),
      destinationByModel: destinations,
      zoneByModel: zones,
      zoneModelKeyLookup: buildHybridAIModelKeyLookup(zones.keys()),
      pricingByModel,
      pricingModelKeyLookup: buildHybridAIModelKeyLookup(pricingByModel.keys()),
      freeTierByModel,
      freeTierModelKeyLookup: buildHybridAIModelKeyLookup(
        freeTierByModel.keys(),
      ),
      legacyModelByName: legacy,
      legacyModelKeyLookup: buildHybridAIModelKeyLookup(legacy.keys()),
      reasoningEffortsByModel,
      reasoningEffortsModelKeyLookup: buildHybridAIModelKeyLookup(
        reasoningEffortsByModel.keys(),
      ),
      adaptiveThinkingByModel,
      adaptiveThinkingModelKeyLookup: buildHybridAIModelKeyLookup(
        adaptiveThinkingByModel.keys(),
      ),
    };
  }

  async function discoverModels(opts?: { force?: boolean }): Promise<string[]> {
    let apiKey = '';
    try {
      apiKey = getHybridAIApiKey();
    } catch (error) {
      if (
        error instanceof MissingRequiredEnvVarError &&
        error.envVar === 'HYBRIDAI_API_KEY'
      ) {
        lastError = null;
        discoveryStore.replaceState(buildEmptyHybridAIDiscoveryState(), {
          skipCache: true,
        });
        return [];
      }
      throw error;
    }

    const state = await discoveryStore.discover(
      () => fetchHybridAIModels(apiKey),
      {
        force: opts?.force,
        onError: (err, staleState) => {
          lastError = errorMessage(err);
          logger.warn({ error: lastError }, 'HybridAI model discovery failed');
          return staleState;
        },
      },
    );
    return [...state.discoveredModelNames];
  }

  return {
    discoverModels,
    getModelNames: () => [...discoveryStore.getState().discoveredModelNames],
    hyUsesFreeModel: (model) => discoveryStore.getState().hyFreeOnly.has(model),
    getLastError: () => lastError,
    getModelContextWindow: (model: string) => {
      const state = discoveryStore.getState();
      const normalized = resolveCachedHybridAIModelKey(
        model,
        state.contextWindowByModel,
        state.contextWindowModelKeyLookup,
      );
      return state.contextWindowByModel.get(normalized) ?? null;
    },
    getModelMaxTokens: (model: string) => {
      const state = discoveryStore.getState();
      const normalized = resolveCachedHybridAIModelKey(
        model,
        state.maxTokensByModel,
        state.maxTokensModelKeyLookup,
      );
      return state.maxTokensByModel.get(normalized) ?? null;
    },
    getModelVisionCapability: (model: string) => {
      const state = discoveryStore.getState();
      const normalized = resolveCachedHybridAIModelKey(
        model,
        state.visionCapabilityByModel,
        state.visionCapabilityModelKeyLookup,
      );
      return state.visionCapabilityByModel.get(normalized) ?? null;
    },
    getModelDestination: (model: string) => {
      const key = normalizeHybridAIModelName(model);
      const destination = discoveryStore.getState().destinationByModel.get(key);
      if (contractedModels.has(key) && (lastError || !destination)) {
        throw new Error(
          'Destination discovery failed or withdrew its contract; refusing an unbound request.',
        );
      }
      // Contracts require an exact catalog ID, never an ambiguous basename.
      return destination ? { ...destination } : null;
    },
    getModelZone: (model: string) => {
      const state = discoveryStore.getState();
      const normalized = resolveCachedHybridAIModelKey(
        model,
        state.zoneByModel,
        state.zoneModelKeyLookup,
      );
      return state.zoneByModel.get(normalized) ?? null;
    },
    getModelPricingUsdPerToken: (model: string) => {
      const state = discoveryStore.getState();
      const normalized = resolveCachedHybridAIModelKey(
        model,
        state.pricingByModel,
        state.pricingModelKeyLookup,
      );
      return state.pricingByModel.get(normalized) ?? null;
    },
    getModelFreeTier: (model: string) => {
      const state = discoveryStore.getState();
      const normalized = resolveCachedHybridAIModelKey(
        model,
        state.freeTierByModel,
        state.freeTierModelKeyLookup,
      );
      return state.freeTierByModel.get(normalized) === true;
    },
    getModelLifecycle: (model: string) => {
      const state = discoveryStore.getState();
      const normalized = resolveCachedHybridAIModelKey(
        model,
        state.legacyModelByName,
        state.legacyModelKeyLookup,
      );
      return state.legacyModelByName.get(normalized) ?? null;
    },
    getModelReasoningEfforts: (model: string) => {
      const state = discoveryStore.getState();
      const normalized = resolveCachedHybridAIModelKey(
        model,
        state.reasoningEffortsByModel,
        state.reasoningEffortsModelKeyLookup,
      );
      return [...(state.reasoningEffortsByModel.get(normalized) ?? [])];
    },
    getModelAdaptiveThinking: (model: string) => {
      const state = discoveryStore.getState();
      const normalized = resolveCachedHybridAIModelKey(
        model,
        state.adaptiveThinkingByModel,
        state.adaptiveThinkingModelKeyLookup,
      );
      return state.adaptiveThinkingByModel.get(normalized) === true;
    },
  };
}

const defaultHybridAIDiscoveryStore = createHybridAIDiscoveryStore();

export async function discoverHybridAIModels(opts?: {
  force?: boolean;
}): Promise<string[]> {
  return defaultHybridAIDiscoveryStore.discoverModels(opts);
}

export function hyUsesFreeModel(model: string): boolean {
  return defaultHybridAIDiscoveryStore.hyUsesFreeModel(model);
}

export function getDiscoveredHybridAIModelNames(): string[] {
  return defaultHybridAIDiscoveryStore.getModelNames();
}

export function getHybridAIModelDiscoveryLastError(): string | null {
  return defaultHybridAIDiscoveryStore.getLastError();
}

export function getDiscoveredHybridAIModelContextWindow(
  model: string,
): number | null {
  return defaultHybridAIDiscoveryStore.getModelContextWindow(model);
}

export function getDiscoveredHybridAIModelMaxTokens(
  model: string,
): number | null {
  return defaultHybridAIDiscoveryStore.getModelMaxTokens(model);
}

export function getDiscoveredHybridAIModelVisionCapability(
  model: string,
): boolean | null {
  return defaultHybridAIDiscoveryStore.getModelVisionCapability(model);
}

export function getDiscoveredHybridAIModelZone(
  model: string,
): ModelRoutingZone | null {
  return defaultHybridAIDiscoveryStore.getModelZone(model);
}

export function getDiscoveredHybridAIModelPricingUsdPerToken(
  model: string,
): { input: number | null; output: number | null } | null {
  return defaultHybridAIDiscoveryStore.getModelPricingUsdPerToken(model);
}

/** Whether HybridAI's wallet never pays for this model (`free_tier`). */
export function isDiscoveredHybridAIFreeTierModel(model: string): boolean {
  return defaultHybridAIDiscoveryStore.getModelFreeTier(model);
}

export function getDiscoveredHybridAIModelLifecycle(
  model: string,
): ModelLifecycle | null {
  return defaultHybridAIDiscoveryStore.getModelLifecycle(model);
}

export function getDiscoveredHybridAIModelDestination(
  model: string,
): HybridAIDestination | null {
  return defaultHybridAIDiscoveryStore.getModelDestination(model);
}

export function getDiscoveredHybridAIModelReasoningEfforts(
  model: string,
): ReasoningEffort[] {
  return defaultHybridAIDiscoveryStore.getModelReasoningEfforts(model);
}

export function getDiscoveredHybridAIModelAdaptiveThinking(
  model: string,
): boolean {
  return defaultHybridAIDiscoveryStore.getModelAdaptiveThinking(model);
}
