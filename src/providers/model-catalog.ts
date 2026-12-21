/**
 * Catalog candidates require known capabilities; input eligibility permits negotiation.
 * Explicit provider negatives override inferred metadata. This module describes
 * models; tool permissions and provider credentials remain separate boundaries.
 */
import type { ReasoningEffort } from '@hybridclaw/contracts/reasoning-effort';
import { errorMessage } from '@hybridclaw/shared/errors';
import { mistral5Size } from '@hybridclaw/shared/provider-wire/mistral';
import { HYBRIDAI_MODEL } from '../config/config.js';
import { getRuntimeConfig } from '../config/runtime-config.js';
import { logger } from '../logger.js';
import {
  discoverAnthropicModels,
  getDiscoveredAnthropicModelContextWindow,
  getDiscoveredAnthropicModelNames,
  getDiscoveredAnthropicModelPricingUsdPerToken,
  getDiscoveredAnthropicModelVisionCapability,
  isDiscoveredAnthropicModelVisionCapable,
} from './anthropic-discovery.js';
import { ANTHROPIC_MODEL_PREFIX } from './anthropic-utils.js';
import {
  discoverCodexModels,
  getDiscoveredCodexModelContextWindow,
  getDiscoveredCodexModelMaxTokens,
  getDiscoveredCodexModelNames,
  getDiscoveredCodexModelPricingUsdPerToken,
} from './codex-discovery.js';
import { resolveModelProvider } from './factory.js';
import {
  discoverHuggingFaceModels,
  getDiscoveredHuggingFaceModelContextWindow,
  getDiscoveredHuggingFaceModelPricingUsdPerToken,
} from './huggingface-discovery.js';
import { HUGGINGFACE_MODEL_PREFIX } from './huggingface-utils.js';
import {
  discoverHybridAIModels,
  getDiscoveredHybridAIModelContextWindow,
  getDiscoveredHybridAIModelLifecycle,
  getDiscoveredHybridAIModelMaxTokens,
  getDiscoveredHybridAIModelNames,
  getDiscoveredHybridAIModelPricingUsdPerToken,
  getDiscoveredHybridAIModelReasoningEfforts,
  getDiscoveredHybridAIModelVisionCapability,
  getDiscoveredHybridAIModelZone,
} from './hybridai-discovery.js';
import { isStaticModelVisionCapable } from './hybridai-models.js';
import {
  discoverAllLocalModels,
  getDiscoveredLocalModelNames,
  getLocalModelInfo,
  resolveLocalModelContextWindow,
} from './local-discovery.js';
import {
  resolveLocalBackendFromEndpointModel,
  resolveLocalEndpointForModel,
} from './local-endpoints.js';
import {
  discoverMistralModels,
  getDiscoveredMistralModelContextWindow,
  getDiscoveredMistralModelLifecycle,
  getDiscoveredMistralModelPricingUsdPerToken,
  getDiscoveredMistralModelVisionCapability,
  isDiscoveredMistralModelVisionCapable,
  resolveDiscoveredMistralModelCanonicalName,
} from './mistral-discovery.js';
import { MISTRAL_MODEL_PREFIX } from './mistral-utils.js';
import {
  MODEL_METADATA_USD_TO_EUR,
  type ModelCapabilityFlags,
  resolveStaticModelCatalogMetadata,
  type StaticModelCatalogMetadata,
} from './model-metadata.js';
import {
  formatHybridAIModelForCatalog,
  formatModelForDisplay,
  HYBRIDAI_MODEL_PREFIX,
} from './model-names.js';
import {
  configuredRemoteRoutingZone,
  type ModelRoutingZone,
  normalizeModelRoutingZone,
} from './model-routing.js';
import {
  CURRENT_MODEL,
  isCuratedLegacyModel,
  type ModelLifecycle,
} from './model-status.js';
import { OPENAI_CODEX_MODEL_PREFIX, OPENAI_MODEL_PREFIX } from './openai.js';
import {
  discoverOpenAICompatRemoteModels,
  getDiscoveredOpenAICompatRemoteModelNames,
  getDiscoveredOpenAICompatRemoteModelPricingUsdPerToken,
} from './openai-compat-discovery.js';
import {
  discoverOpenRouterModels,
  getDiscoveredOpenRouterModelContextWindow,
  getDiscoveredOpenRouterModelMaxTokens,
  getDiscoveredOpenRouterModelPricingUsdPerToken,
  getDiscoveredOpenRouterModelVisionCapability,
  isDiscoveredOpenRouterModelFree,
  isDiscoveredOpenRouterModelVisionCapable,
} from './openrouter-discovery.js';
import { OPENROUTER_MODEL_PREFIX } from './openrouter-utils.js';
import { PROVIDER_ALIASES } from './provider-aliases.js';
import {
  inferProviderFromModelPrefix,
  isRuntimeProviderId,
  LOCAL_BACKEND_IDS,
  OPENAI_COMPAT_REMOTE_PROVIDER_IDS,
  providerModelPrefix,
  type RuntimeProviderId,
} from './provider-ids.js';

export type ModelCatalogProviderFilter = RuntimeProviderId | 'local';

export interface ModelCatalogMetadata extends StaticModelCatalogMetadata {
  zone: ModelRoutingZone;
  pricingUsdPerToken: ModelCatalogPricingUsdPerToken;
}

export interface ModelCatalogPricingUsdPerToken {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

const ANTHROPIC_CACHE_READ_INPUT_MULTIPLIER = 0.1;
const ANTHROPIC_CACHE_WRITE_INPUT_MULTIPLIER = 1.25;
const UNPRICED_MODEL: ModelCatalogPricingUsdPerToken = {
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite: null,
};

export type ModelCapabilityRequirements = Partial<ModelCapabilityFlags>;

export interface ModelCatalogSelection {
  model: string;
  metadata: ModelCatalogMetadata;
  estimatedUnitCostUsd: number | null;
}

export interface ModelCatalogSelectionOptions {
  models?: string[];
  excludeModels?: string[];
  provider?: string;
}

export interface ModelCatalogRefreshFailure {
  provider: string;
  error: string;
}

export interface ModelCatalogRefreshResult {
  attempted: number;
  fulfilled: number;
  rejected: number;
  discoveredModelCount: number;
  failures: ModelCatalogRefreshFailure[];
}

function compareModelNames(
  left: string,
  right: string,
  providerFilter?: ModelCatalogProviderFilter | null,
): number {
  if (providerFilter === 'openrouter') {
    const leftIsFree = isAvailableModelFree(left);
    const rightIsFree = isAvailableModelFree(right);
    if (leftIsFree !== rightIsFree) {
      return leftIsFree ? -1 : 1;
    }
  }
  return left.localeCompare(right, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function isAvailableModelFree(model: string): boolean {
  const normalized = String(model || '').trim();
  return (
    normalized.toLowerCase().startsWith(OPENROUTER_MODEL_PREFIX) &&
    isDiscoveredOpenRouterModelFree(normalized)
  );
}

function modelMeetsCapabilityRequirements(
  metadata: ModelCatalogMetadata,
  requirements: ModelCapabilityRequirements,
): boolean {
  for (const [capability, required] of Object.entries(requirements) as Array<
    [keyof ModelCapabilityFlags, boolean | undefined]
  >) {
    if (required === undefined) continue;
    if (metadata.capabilities[capability] !== required) return false;
  }
  return true;
}

function estimateModelUnitCostUsd(
  pricing: ModelCatalogMetadata['pricingUsdPerToken'],
): number | null {
  if (pricing.input == null && pricing.output == null) return null;
  const input = pricing.input ?? pricing.output ?? 0;
  const output = pricing.output ?? pricing.input ?? 0;
  return input + output;
}

function hasModelPrefix(model: string, prefix: string): boolean {
  return String(model || '')
    .trim()
    .toLowerCase()
    .startsWith(prefix);
}

function isLocalPrefixedModel(model: string): boolean {
  return (
    LOCAL_BACKEND_IDS.some((id) =>
      hasModelPrefix(model, providerModelPrefix(id)),
    ) || Boolean(resolveLocalBackendFromEndpointModel(model))
  );
}

function resolveModelProviderOrNull(
  model: string,
): ReturnType<typeof resolveModelProvider> | null {
  try {
    return resolveModelProvider(model);
  } catch {
    return null;
  }
}

export function normalizeModelCatalogProviderFilter(
  value: string | undefined,
): ModelCatalogProviderFilter | null {
  const normalized = String(value || '')
    .trim()
    .toLowerCase();
  if (!normalized) return null;
  const alias = PROVIDER_ALIASES[normalized];
  if (alias) return alias;
  if (normalized === 'local' || isRuntimeProviderId(normalized)) {
    return normalized;
  }
  return null;
}

function matchesProviderFilter(
  model: string,
  providerFilter: ModelCatalogProviderFilter,
): boolean {
  const normalized = String(model || '').trim();
  if (!normalized) return false;

  if (providerFilter === 'local') return isLocalPrefixedModel(normalized);

  const endpointBackend = resolveLocalBackendFromEndpointModel(normalized);
  if (endpointBackend) return providerFilter === endpointBackend;

  if (providerFilter !== 'hybridai') {
    return hasModelPrefix(normalized, providerModelPrefix(providerFilter));
  }

  return (
    !isLocalPrefixedModel(normalized) &&
    resolveModelProviderOrNull(normalized) === 'hybridai'
  );
}

export function dedupeExplicitModelNames(
  models: Array<string | null | undefined>,
): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const rawModel of models) {
    const model = rawModel?.trim() || null;
    if (!model || seen.has(model)) continue;
    seen.add(model);
    deduped.push(model);
  }
  return deduped;
}

function normalizeAvailableCatalogModel(rawModel: string): string | null {
  const originalModel = String(rawModel || '').trim();
  const model =
    !isLocalPrefixedModel(originalModel) &&
    resolveModelProviderOrNull(originalModel) === 'hybridai'
      ? formatHybridAIModelForCatalog(originalModel)
      : originalModel;
  if (!model) return null;

  const canonicalModel = hasModelPrefix(model, MISTRAL_MODEL_PREFIX)
    ? resolveDiscoveredMistralModelCanonicalName(model)
    : model;
  return canonicalModel || null;
}

export function getSupportedModelReasoningEfforts(
  provider: string | null | undefined,
  model: string,
): ReasoningEffort[] {
  if (provider === 'mistral' && mistral5Size(model))
    return ['low', 'high', 'xhigh'];
  if (String(provider || '').toLowerCase() !== 'hybridai') return [];
  return getDiscoveredHybridAIModelReasoningEfforts(model);
}

export function resolveSupportedReasoningEffort(
  provider: string | null | undefined,
  model: string,
  reasoningEffort: ReasoningEffort | undefined,
): ReasoningEffort | undefined {
  if (!reasoningEffort) return undefined;
  if (String(provider || '').toLowerCase() !== 'hybridai') {
    return reasoningEffort;
  }
  return getDiscoveredHybridAIModelReasoningEfforts(model).includes(
    reasoningEffort,
  )
    ? reasoningEffort
    : undefined;
}

/**
 * A provider that publishes deprecation fields owns its models' status; the
 * curated table covers providers that publish none.
 */
export function getModelLifecycle(model: string): ModelLifecycle {
  const normalized = String(model || '').trim();
  if (hasModelPrefix(normalized, MISTRAL_MODEL_PREFIX)) {
    return getDiscoveredMistralModelLifecycle(normalized) ?? CURRENT_MODEL;
  }
  if (
    !isLocalPrefixedModel(normalized) &&
    resolveModelProviderOrNull(normalized) === 'hybridai'
  ) {
    return getDiscoveredHybridAIModelLifecycle(normalized) ?? CURRENT_MODEL;
  }
  return isCuratedLegacyModel(normalized)
    ? { status: 'legacy', replacement: null }
    : CURRENT_MODEL;
}

function isLegacyModel(model: string): boolean {
  return getModelLifecycle(model).status === 'legacy';
}

/** Stable order that keeps the list's own ranking but puts legacy last. */
function sortCurrentModelsFirst(models: readonly string[]): string[] {
  return [...models].sort(
    (left, right) => Number(isLegacyModel(left)) - Number(isLegacyModel(right)),
  );
}

function dedupeModelList(models: string[]): string[] {
  return dedupeExplicitModelNames(models.map(normalizeAvailableCatalogModel));
}

function collectModelsForProvider(
  filter: ModelCatalogProviderFilter,
): string[] {
  const config = getRuntimeConfig();
  switch (filter) {
    case 'hybridai':
      return [HYBRIDAI_MODEL, ...getDiscoveredHybridAIModelNames()];
    case 'openai':
      return config.openai.enabled ? config.openai.models : [];
    case 'openai-codex':
      return getDiscoveredCodexModelNames();
    case 'anthropic': {
      const discovered = getDiscoveredAnthropicModelNames();
      return discovered.length > 0
        ? discovered
        : config.anthropic.enabled
          ? config.anthropic.models
          : [];
    }
    case 'local':
    case 'ollama':
    case 'lmstudio':
    case 'llamacpp':
    case 'vllm':
    case 'mlx':
      return getDiscoveredLocalModelNames();
    case 'openrouter':
    case 'mistral':
    case 'huggingface':
      return getDiscoveredOpenAICompatRemoteModelNames();
    case 'gemini':
    case 'deepseek':
    case 'xai':
    case 'zai':
    case 'kimi':
    case 'minimax':
    case 'dashscope':
    case 'xiaomi':
    case 'nebius':
    case 'kilo': {
      const section = config[filter];
      return [
        ...getDiscoveredOpenAICompatRemoteModelNames(),
        ...(section.enabled ? section.models : []),
      ];
    }
  }
}

export function getAvailableModelList(provider?: string): string[] {
  const config = getRuntimeConfig();
  const normalizedProvider = normalizeModelCatalogProviderFilter(provider);

  if (provider && normalizedProvider === null) return [];

  const rawModels = normalizedProvider
    ? collectModelsForProvider(normalizedProvider)
    : [
        HYBRIDAI_MODEL,
        ...(config.openai.enabled ? config.openai.models : []),
        ...getDiscoveredCodexModelNames(),
        ...collectModelsForProvider('anthropic'),
        ...getDiscoveredHybridAIModelNames(),
        ...getDiscoveredLocalModelNames(),
        ...getDiscoveredOpenAICompatRemoteModelNames(),
        ...OPENAI_COMPAT_REMOTE_PROVIDER_IDS.flatMap((id) =>
          config[id].enabled ? config[id].models : [],
        ),
      ];

  const models = dedupeModelList(rawModels);

  if (!normalizedProvider) {
    return models.sort((left, right) => compareModelNames(left, right));
  }

  const filteredModels = models.filter((model) =>
    matchesProviderFilter(model, normalizedProvider),
  );
  if (normalizedProvider === 'anthropic') return filteredModels;
  return filteredModels.sort((left, right) =>
    compareModelNames(left, right, normalizedProvider),
  );
}

export async function refreshAvailableModelCatalogs(opts?: {
  includeHybridAI?: boolean;
  localMaxAgeMs?: number;
}): Promise<ModelCatalogRefreshResult> {
  const tasks: Array<{
    provider: string;
    refresh: () => Promise<readonly unknown[]>;
  }> = [
    { provider: 'openai-codex', refresh: discoverCodexModels },
    { provider: 'anthropic', refresh: discoverAnthropicModels },
    {
      provider: 'local',
      refresh: () => discoverAllLocalModels({ maxAgeMs: opts?.localMaxAgeMs }),
    },
    { provider: 'huggingface', refresh: discoverHuggingFaceModels },
    { provider: 'mistral', refresh: discoverMistralModels },
    { provider: 'openrouter', refresh: discoverOpenRouterModels },
    {
      provider: 'openai-compatible',
      refresh: async () => {
        await discoverOpenAICompatRemoteModels();
        return getDiscoveredOpenAICompatRemoteModelNames();
      },
    },
    ...(opts?.includeHybridAI
      ? [{ provider: 'hybridai', refresh: discoverHybridAIModels }]
      : []),
  ];
  const results = await Promise.allSettled(
    tasks.map(async (task) => ({
      provider: task.provider,
      models: await task.refresh(),
    })),
  );

  let discoveredModelCount = 0;
  const failures: ModelCatalogRefreshFailure[] = [];
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (result.status === 'fulfilled') {
      discoveredModelCount += result.value.models.length;
      continue;
    }
    failures.push({
      provider: tasks[index]?.provider ?? 'unknown',
      error: errorMessage(result.reason),
    });
  }

  if (failures.length > 0) {
    logger.warn(
      {
        failures,
        attempted: tasks.length,
        fulfilled: tasks.length - failures.length,
        discoveredModelCount,
      },
      'Model catalog refresh completed with provider failures',
    );
  }

  return {
    attempted: tasks.length,
    fulfilled: tasks.length - failures.length,
    rejected: failures.length,
    discoveredModelCount,
    failures,
  };
}

export async function refreshModelCatalogMetadata(
  model: string,
): Promise<void> {
  const normalized = String(model || '').trim();
  if (!normalized) return;

  if (isLocalPrefixedModel(normalized)) {
    await discoverAllLocalModels();
    return;
  }
  if (hasModelPrefix(normalized, OPENAI_MODEL_PREFIX)) return;
  if (hasModelPrefix(normalized, OPENAI_CODEX_MODEL_PREFIX)) {
    await discoverCodexModels();
    return;
  }
  if (hasModelPrefix(normalized, ANTHROPIC_MODEL_PREFIX)) {
    await discoverAnthropicModels();
    return;
  }
  if (hasModelPrefix(normalized, OPENROUTER_MODEL_PREFIX)) {
    await discoverOpenRouterModels();
    return;
  }
  if (hasModelPrefix(normalized, MISTRAL_MODEL_PREFIX)) {
    await discoverMistralModels();
    return;
  }
  if (hasModelPrefix(normalized, HUGGINGFACE_MODEL_PREFIX)) {
    await discoverHuggingFaceModels();
    return;
  }
  for (const id of OPENAI_COMPAT_REMOTE_PROVIDER_IDS) {
    if (hasModelPrefix(normalized, providerModelPrefix(id))) {
      await discoverOpenAICompatRemoteModels();
      return;
    }
  }
  await discoverHybridAIModels();
}

function resolveKnownModelContextWindow(
  model: string,
  staticMetadata: StaticModelCatalogMetadata,
): number | null {
  return (
    resolveLocalModelContextWindow(model) ??
    getDiscoveredCodexModelContextWindow(model) ??
    getDiscoveredHuggingFaceModelContextWindow(model) ??
    getDiscoveredHybridAIModelContextWindow(model) ??
    getDiscoveredMistralModelContextWindow(model) ??
    getDiscoveredAnthropicModelContextWindow(model) ??
    getDiscoveredOpenRouterModelContextWindow(model) ??
    staticMetadata.contextWindow
  );
}

function resolveKnownModelMaxTokens(
  model: string,
  staticMetadata: StaticModelCatalogMetadata,
): number | null {
  const info = getLocalModelInfo(model);
  return (
    info?.maxTokens ??
    getDiscoveredCodexModelMaxTokens(model) ??
    getDiscoveredHybridAIModelMaxTokens(model) ??
    getDiscoveredOpenRouterModelMaxTokens(model) ??
    staticMetadata.maxTokens
  );
}

function usesAnthropicCachePricing(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return normalized.startsWith('anthropic/') || normalized.includes('claude');
}

function normalizeCatalogPricing(
  model: string,
  pricing: {
    input: number | null;
    output: number | null;
    cacheRead?: number | null;
    cacheWrite?: number | null;
  },
): ModelCatalogPricingUsdPerToken {
  const anthropicDefaults =
    pricing.input != null && usesAnthropicCachePricing(model);
  return {
    input: pricing.input,
    output: pricing.output,
    cacheRead:
      pricing.cacheRead ??
      (anthropicDefaults
        ? (pricing.input as number) * ANTHROPIC_CACHE_READ_INPUT_MULTIPLIER
        : null),
    cacheWrite:
      pricing.cacheWrite ??
      (anthropicDefaults
        ? (pricing.input as number) * ANTHROPIC_CACHE_WRITE_INPUT_MULTIPLIER
        : null),
  };
}

function resolveKnownModelPricingUsdPerToken(
  model: string,
): ModelCatalogPricingUsdPerToken {
  return normalizeCatalogPricing(model, resolveDiscoveredPricing(model));
}

function resolveDiscoveredPricing(model: string): {
  input: number | null;
  output: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
} {
  const size = hasModelPrefix(model, MISTRAL_MODEL_PREFIX)
    ? mistral5Size(model)
    : null;
  if (size) {
    const discovered = getDiscoveredMistralModelPricingUsdPerToken(model);
    if (discovered) return discovered;
    if (
      configuredRemoteRoutingZone(model, getRuntimeConfig().mistral.baseUrl) !==
      'eu-provider'
    )
      return UNPRICED_MODEL;
    // December 2026 preview list prices per million, plus EU regional inference.
    const unit = 1.1 / 1_000_000;
    return {
      input: (size === 'nano' ? 0.105 : 0.21) * unit,
      output: (size === 'nano' ? 0.3 : 0.6) * unit,
      cacheRead: (size === 'nano' ? 0.0125 : 0.025) * unit,
    };
  }
  // Hosted decision rates are input-only (EUR per million, December 2026).
  if (model === 'melious/clef' || model === 'melious/clef-flash') {
    const price = model === 'melious/clef' ? 0.22 : 0.033;
    return {
      input: (price * MODEL_METADATA_USD_TO_EUR.usdPerEur) / 1_000_000,
      output: 0,
    };
  }
  // TypeSafe published pricing, verified 2026-09-21: $0.042/M input, free output.
  // https://typesafe.ai/blog/introducing-system-one-models-and-jev
  if (/^jev\/jev-(latest|1\.13(?:\.\d+)?)$/.test(model)) {
    return { input: 0.042 / 1_000_000, output: 0 };
  }
  if (isLocalPrefixedModel(model)) {
    const info = getLocalModelInfo(model);
    if (info) return info.cost;
    const endpointPricing =
      resolveLocalEndpointForModel(model)?.endpoint.pricing;
    return {
      input:
        endpointPricing?.inputEurPerMillion == null
          ? null
          : (endpointPricing.inputEurPerMillion *
              MODEL_METADATA_USD_TO_EUR.usdPerEur) /
            1_000_000,
      output:
        endpointPricing?.outputEurPerMillion == null
          ? null
          : (endpointPricing.outputEurPerMillion *
              MODEL_METADATA_USD_TO_EUR.usdPerEur) /
            1_000_000,
    };
  }
  if (hasModelPrefix(model, OPENAI_CODEX_MODEL_PREFIX)) {
    return getDiscoveredCodexModelPricingUsdPerToken(model) ?? UNPRICED_MODEL;
  }
  if (hasModelPrefix(model, OPENAI_MODEL_PREFIX)) {
    return UNPRICED_MODEL;
  }
  return (
    getDiscoveredHybridAIModelPricingUsdPerToken(model) ??
    getDiscoveredOpenRouterModelPricingUsdPerToken(model) ??
    getDiscoveredMistralModelPricingUsdPerToken(model) ??
    getDiscoveredHuggingFaceModelPricingUsdPerToken(model) ??
    getDiscoveredAnthropicModelPricingUsdPerToken(model) ??
    getDiscoveredOpenAICompatRemoteModelPricingUsdPerToken(model) ??
    UNPRICED_MODEL
  );
}

function resolveKnownModelZone(model: string): ModelRoutingZone {
  if (isLocalPrefixedModel(model)) {
    return normalizeModelRoutingZone(
      getLocalModelInfo(model)?.zone ??
        resolveLocalEndpointForModel(model)?.endpoint.zone ??
        'local',
    );
  }
  const configuredZone = configuredRemoteRoutingZone(
    model,
    getRuntimeConfig().mistral.baseUrl,
  );
  if (configuredZone) return configuredZone;
  const normalized = model.trim().toLowerCase();
  if (
    normalized.startsWith(HYBRIDAI_MODEL_PREFIX) ||
    !normalized.includes('/')
  ) {
    return normalizeModelRoutingZone(getDiscoveredHybridAIModelZone(model));
  }
  return 'cloud';
}

export function getModelCatalogMetadata(model: string): ModelCatalogMetadata {
  const staticMetadata = resolveStaticModelCatalogMetadata(model);
  const contextWindow = resolveKnownModelContextWindow(model, staticMetadata);
  const maxTokens = resolveKnownModelMaxTokens(model, staticMetadata);
  const pricingUsdPerToken = resolveKnownModelPricingUsdPerToken(model);
  const zone = resolveKnownModelZone(model);
  const vision = isModelVisionCapable(model);

  return {
    ...staticMetadata,
    known:
      staticMetadata.known ||
      contextWindow != null ||
      maxTokens != null ||
      vision,
    contextWindow,
    maxTokens,
    zone,
    pricingUsdPerToken,
    capabilities: {
      ...staticMetadata.capabilities,
      vision,
    },
  };
}

export function selectModelsByCapabilityAndCost(
  requirements: ModelCapabilityRequirements,
  options: ModelCatalogSelectionOptions = {},
): ModelCatalogSelection[] {
  const excluded = new Set(
    (options.excludeModels || []).map((model) => model.trim()).filter(Boolean),
  );
  const models = dedupeModelList(
    options.models || getAvailableModelList(options.provider),
  ).filter((model) => !excluded.has(model));

  return models
    .map((model) => {
      const metadata = getModelCatalogMetadata(model);
      if (!modelMeetsCapabilityRequirements(metadata, requirements)) {
        return null;
      }
      return {
        model,
        metadata,
        estimatedUnitCostUsd: estimateModelUnitCostUsd(
          metadata.pricingUsdPerToken,
        ),
      };
    })
    .filter((entry): entry is ModelCatalogSelection => entry != null)
    .sort((left, right) => {
      const leftLegacy = isLegacyModel(left.model);
      if (leftLegacy !== isLegacyModel(right.model)) return leftLegacy ? 1 : -1;
      const leftCost = left.estimatedUnitCostUsd;
      const rightCost = right.estimatedUnitCostUsd;
      if (leftCost != null && rightCost != null && leftCost !== rightCost) {
        return leftCost - rightCost;
      }
      if (leftCost != null && rightCost == null) return -1;
      if (leftCost == null && rightCost != null) return 1;
      return compareModelNames(left.model, right.model);
    });
}

export function findCheapestModelMeetingCapabilities(
  requirements: ModelCapabilityRequirements,
  options: ModelCatalogSelectionOptions = {},
): string | null {
  return (
    selectModelsByCapabilityAndCost(requirements, options)[0]?.model ?? null
  );
}

/**
 * Returns true if the model is known to support vision (image input).
 * Checks both OpenRouter discovery data and the static capability list.
 */
export function isModelVisionCapable(model: string): boolean {
  const normalized = String(model || '').trim();
  if (!normalized) return false;
  const local = getLocalModelInfo(normalized);
  if (local || isLocalPrefixedModel(normalized)) {
    return local?.vision ?? isStaticModelVisionCapable(normalized);
  }
  if (hasModelPrefix(normalized, OPENROUTER_MODEL_PREFIX)) {
    return isDiscoveredOpenRouterModelVisionCapable(normalized);
  }
  if (resolveModelProviderOrNull(normalized) === 'hybridai') {
    const discoveredHybridAIVision =
      getDiscoveredHybridAIModelVisionCapability(normalized);
    if (discoveredHybridAIVision != null) return discoveredHybridAIVision;
  }
  return (
    isDiscoveredMistralModelVisionCapable(normalized) ||
    isDiscoveredAnthropicModelVisionCapable(normalized) ||
    isDiscoveredOpenRouterModelVisionCapable(normalized) ||
    isStaticModelVisionCapable(normalized)
  );
}

/** Explicit input metadata wins; unknown models retain endpoint negotiation. */
export async function canModelAcceptVisualMedia(
  model: string,
): Promise<boolean> {
  if (isLocalPrefixedModel(model) && resolveModelProviderOrNull(model)) {
    await discoverAllLocalModels();
  }
  const localVision = getLocalModelInfo(model)?.vision;
  if (localVision != null) return localVision;
  if (hasModelPrefix(model, OPENROUTER_MODEL_PREFIX)) {
    // The executor resolves credentials later; first-turn IPC needs discovery now.
    await discoverOpenRouterModels();
  }
  const readers: Partial<Record<string, (name: string) => boolean | null>> = {
    openrouter: getDiscoveredOpenRouterModelVisionCapability,
    hybridai: getDiscoveredHybridAIModelVisionCapability,
    anthropic: getDiscoveredAnthropicModelVisionCapability,
    mistral: getDiscoveredMistralModelVisionCapability,
  };
  const provider =
    inferProviderFromModelPrefix(model) ?? resolveModelProviderOrNull(model);
  const discovered = provider ? readers[provider]?.(model) : null;
  if (typeof discovered === 'boolean') return discovered;
  return (
    isModelVisionCapable(model) ||
    !resolveStaticModelCatalogMetadata(model).known
  );
}

/**
 * Returns the first vision-capable model from the available model list,
 * preferring models from the same provider prefix as `preferredModel`.
 * Returns null if no vision-capable model is found.
 */
export function findVisionCapableModel(preferredModel?: string): string | null {
  const visionModels = sortCurrentModelsFirst(
    getAvailableModelList().filter((m) => isModelVisionCapable(m)),
  );
  if (visionModels.length === 0) return null;

  // Prefer a model from the same provider as the preferred model.
  if (preferredModel) {
    const slashIndex = preferredModel.indexOf('/');
    if (slashIndex > 0) {
      const prefix = preferredModel.slice(0, slashIndex + 1).toLowerCase();
      const sameProvider = visionModels.find((m) =>
        m.toLowerCase().startsWith(prefix),
      );
      if (sameProvider) return sameProvider;
    }
  }

  return visionModels[0];
}

export async function getAvailableModelChoices(
  limit = 25,
  opts?: { includeHybridAI?: boolean },
): Promise<Array<{ name: string; value: string }>> {
  await refreshAvailableModelCatalogs(opts);
  return sortCurrentModelsFirst(getAvailableModelList())
    .slice(0, Math.max(0, limit))
    .map((model) => ({
      name: formatModelForDisplay(model),
      value: model,
    }));
}
