/**
 * Gateway auxiliary provider resolution — chooses the initial provider context
 * and ordered fallback candidates (local → remote → session) for a text
 * auxiliary call, respecting `allowFallback: false` and provider health probes.
 *
 * NOT the per-provider HTTP callers (`hybridai.ts`, `anthropic.ts`,
 * `openai.ts`, `local-ollama.ts`, `openai-compat-text.ts`) or retry/telemetry
 * wrapper (`auxiliary.ts`); this module never issues model completions itself.
 */

import { errorMessage } from '@hybridclaw/shared/errors';
import { getProviderContextError } from '@hybridclaw/shared/provider-context';
import { resolveProviderRequestMaxTokens } from '@hybridclaw/shared/request-max-tokens';
import { toGatewayModelProviderKey } from '../gateway/model-provider-keys.js';
import { getGatewayAdminProviderStatus } from '../gateway/provider-status.js';
import { logger } from '../logger.js';
import {
  type AuxiliaryModelCallParams,
  type AuxiliaryTextCallContext,
  type AuxiliaryTextTask,
  auxiliaryContextKey,
  type RuntimeProvider,
  serializeAuxiliaryError,
} from './auxiliary-http.js';
import {
  resolveModelProvider,
  resolveModelRuntimeCredentials,
  resolveProviderForModel,
  UnknownModelProviderError,
} from './factory.js';
import { discoverAllLocalModels } from './local-discovery.js';
import { localBackendsProbe } from './local-health.js';
import {
  inferProviderFromModelPrefix,
  isLocalBackendType,
} from './provider-ids.js';
import {
  isAuxiliaryTaskDisabled,
  normalizeAuxiliaryProviderModel,
  normalizeMaxTokens,
  resolveDefaultAuxiliaryModelForProvider,
  resolveTaskModelPolicy,
} from './task-routing.js';

const REMOTE_AUXILIARY_FALLBACKS: Array<{
  provider: RuntimeProvider;
  model: string;
}> = [
  {
    provider: 'openrouter',
    model: 'openrouter/google/gemini-2.5-flash-lite',
  },
  {
    provider: 'anthropic',
    model: 'anthropic/claude-haiku-4-5',
  },
  {
    provider: 'openai-codex',
    model: 'openai-codex/gpt-5.4-mini',
  },
  {
    provider: 'gemini',
    model: 'gemini/gemini-2.5-flash-lite',
  },
];

const LOCAL_AUXILIARY_FALLBACK_ORDER: RuntimeProvider[] = [
  'vllm',
  'mlx',
  'lmstudio',
  'llamacpp',
  'ollama',
];

const FALLBACK_PROVIDER_STATUS_TTL_MS = 30_000;

let fallbackProviderStatusCache: {
  at: number;
  promise: ReturnType<typeof getGatewayAdminProviderStatus>;
} | null = null;

function validateContext(
  task: AuxiliaryTextTask,
  context: Partial<AuxiliaryTextCallContext>,
): asserts context is AuxiliaryTextCallContext {
  const contextError = getProviderContextError({
    provider: context.provider,
    providerMethod: context.providerMethod,
    baseUrl: context.baseUrl,
    apiKey: context.apiKey,
    model: context.model,
    toolName: task,
  });
  if (contextError) throw new Error(contextError);
}

function buildResolvedContext(
  params: AuxiliaryTextCallContext & {
    task: AuxiliaryTextTask;
    discoveredMaxTokens?: number;
  },
): AuxiliaryTextCallContext {
  const providerMaxTokens = resolveProviderRequestMaxTokens({
    model: params.model,
    discoveredMaxTokens: params.discoveredMaxTokens,
  });
  const context: Partial<AuxiliaryTextCallContext> = {
    provider: params.provider,
    providerMethod: params.providerMethod,
    baseUrl: params.baseUrl.trim(),
    apiKey: params.apiKey.trim(),
    model: params.model.trim(),
    routingModel: params.routingModel,
    chatbotId: params.chatbotId.trim(),
    enableRag: params.enableRag,
    requestHeaders: params.requestHeaders ? { ...params.requestHeaders } : {},
    maxTokens: normalizeMaxTokens(params.maxTokens) ?? providerMaxTokens,
  };
  validateContext(params.task, context);
  return context;
}

async function resolveContextFromModel(params: {
  task: AuxiliaryTextTask;
  model: string;
  agentId?: string;
  chatbotId?: string;
  enableRag: boolean;
  maxTokens?: number;
  expectedProvider?: RuntimeProvider;
}): Promise<AuxiliaryTextCallContext> {
  const model = params.model.trim();
  if (!model) {
    throw new Error(`${params.task} is not configured: missing model context.`);
  }
  const resolved = await resolveModelRuntimeCredentials({
    model,
    chatbotId: params.chatbotId,
    enableRag: params.enableRag,
    agentId: params.agentId,
  });
  if (
    params.expectedProvider &&
    resolved.provider !== params.expectedProvider
  ) {
    throw new Error(
      `Provider "${params.expectedProvider}" is not available for model "${model}".`,
    );
  }
  return buildResolvedContext({
    task: params.task,
    provider: resolved.provider,
    providerMethod: resolved.providerMethod,
    baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    model: resolved.model || model,
    routingModel: resolved.routingModel,
    chatbotId: resolved.chatbotId,
    enableRag: resolved.enableRag,
    requestHeaders: resolved.requestHeaders,
    maxTokens: params.maxTokens,
    discoveredMaxTokens: resolved.maxTokens,
  });
}

async function resolveExplicitTextCallContext(
  params: AuxiliaryModelCallParams,
): Promise<AuxiliaryTextCallContext | null> {
  if (typeof params.provider !== 'string' && !params.model?.trim()) {
    return null;
  }

  const providerSelection = params.provider || 'auto';
  const explicitModel = params.model?.trim() ?? '';
  if (providerSelection === 'auto' && !explicitModel) return null;

  const model =
    providerSelection === 'auto'
      ? explicitModel
      : normalizeAuxiliaryProviderModel({
          provider: providerSelection,
          model: explicitModel,
        });

  if (!model) {
    throw new Error(
      `Provider "${providerSelection}" is selected for task "${params.task}", but no default model is configured.`,
    );
  }

  return resolveContextFromModel({
    task: params.task,
    model,
    agentId: params.agentId,
    chatbotId: params.fallbackChatbotId,
    enableRag: false,
    maxTokens: params.maxTokens,
    expectedProvider:
      providerSelection === 'auto'
        ? inferProviderFromModelPrefix(model)
        : providerSelection,
  });
}

async function getFallbackProviderStatus() {
  const now = Date.now();
  if (
    fallbackProviderStatusCache &&
    now - fallbackProviderStatusCache.at < FALLBACK_PROVIDER_STATUS_TTL_MS
  ) {
    return fallbackProviderStatusCache.promise;
  }
  const promise = getGatewayAdminProviderStatus();
  fallbackProviderStatusCache = { at: now, promise };
  return promise;
}

async function isFallbackProviderHealthy(
  provider: RuntimeProvider,
): Promise<boolean> {
  const status = await getFallbackProviderStatus();
  return status[toGatewayModelProviderKey(provider)]?.reachable === true;
}

function resolveFallbackMaxTokens(
  params: AuxiliaryModelCallParams,
  maxTokens?: number,
): number | undefined {
  return (
    normalizeMaxTokens(maxTokens) ??
    normalizeMaxTokens(params.maxTokens) ??
    normalizeMaxTokens(params.fallbackMaxTokens)
  );
}

async function collectRemoteFallbacks(params: {
  params: AuxiliaryModelCallParams;
  maxTokens?: number;
  stopAfterFirst?: boolean;
}): Promise<{
  contexts: Array<{ context: AuxiliaryTextCallContext; modelHint: string }>;
  errors: string[];
  unhealthyProviders: RuntimeProvider[];
}> {
  const contexts: Array<{
    context: AuxiliaryTextCallContext;
    modelHint: string;
  }> = [];
  const errors: string[] = [];
  const unhealthyProviders: RuntimeProvider[] = [];
  const maxTokens = resolveFallbackMaxTokens(params.params, params.maxTokens);

  for (const candidate of REMOTE_AUXILIARY_FALLBACKS) {
    if (!(await isFallbackProviderHealthy(candidate.provider))) {
      unhealthyProviders.push(candidate.provider);
      continue;
    }
    try {
      const context = await resolveContextFromModel({
        task: params.params.task,
        model: candidate.model,
        agentId: params.params.agentId,
        enableRag: false,
        maxTokens,
        expectedProvider: candidate.provider,
      });
      contexts.push({ context, modelHint: candidate.model });
      if (params.stopAfterFirst) break;
    } catch (error) {
      errors.push(`${candidate.provider}: ${errorMessage(error)}`);
    }
  }
  return { contexts, errors, unhealthyProviders };
}

async function resolveRemoteFallbackContext(params: {
  params: AuxiliaryModelCallParams;
  primaryError: unknown;
  modelHint?: string;
  primaryProvider?: RuntimeProvider;
  logMessage?: string;
  maxTokens?: number;
}): Promise<AuxiliaryTextCallContext> {
  const { contexts, errors, unhealthyProviders } = await collectRemoteFallbacks(
    {
      params: params.params,
      maxTokens: params.maxTokens,
      stopAfterFirst: true,
    },
  );
  const first = contexts[0];
  if (first) {
    logger.warn(
      {
        task: params.params.task,
        primaryProvider:
          params.primaryProvider || params.params.provider || 'auto',
        fallbackProvider: first.context.provider,
        modelHint: first.modelHint,
        primaryModelHint: params.modelHint?.trim() || undefined,
        primaryError: serializeAuxiliaryError(params.primaryError),
      },
      params.logMessage ??
        'Auxiliary provider resolution failed; using remote fallback',
    );
    return first.context;
  }

  throw new Error(
    errors.join('; ') ||
      (unhealthyProviders.length > 0
        ? `no healthy remote fallback provider available; unhealthy providers: ${unhealthyProviders.join(', ')}`
        : 'no remote fallback configured'),
  );
}

async function resolveSessionFallbackContext(params: {
  params: AuxiliaryModelCallParams;
  maxTokens?: number;
}): Promise<AuxiliaryTextCallContext | null> {
  const model = params.params.fallbackModel?.trim() ?? '';
  if (!model) return null;
  return resolveContextFromModel({
    task: params.params.task,
    model,
    agentId: params.params.agentId,
    chatbotId: params.params.fallbackChatbotId,
    enableRag: params.params.fallbackEnableRag ?? false,
    maxTokens: resolveFallbackMaxTokens(params.params, params.maxTokens),
  });
}

function resolveLocalProviderForModel(
  model: string | null | undefined,
): RuntimeProvider | undefined {
  const trimmed = model?.trim() ?? '';
  if (!trimmed) return undefined;
  const explicitProvider = inferProviderFromModelPrefix(trimmed);
  if (explicitProvider) {
    return isLocalBackendType(explicitProvider) ? explicitProvider : undefined;
  }
  const resolvedProvider = resolveModelProvider(trimmed);
  return isLocalBackendType(resolvedProvider) ? resolvedProvider : undefined;
}

function resolveLocalFallbackProviderOrder(params: {
  params: AuxiliaryModelCallParams;
  modelHint?: string;
}): RuntimeProvider[] {
  const providers: RuntimeProvider[] = [];
  const seen = new Set<string>();
  const pushProvider = (provider: RuntimeProvider | undefined): void => {
    if (!provider || !isLocalBackendType(provider) || seen.has(provider)) {
      return;
    }
    seen.add(provider);
    providers.push(provider);
  };

  for (const provider of LOCAL_AUXILIARY_FALLBACK_ORDER) {
    pushProvider(provider);
  }
  pushProvider(resolveLocalProviderForModel(params.params.fallbackModel));
  pushProvider(resolveLocalProviderForModel(params.modelHint));
  return providers;
}

function resolveLocalCandidateProvider(
  model: string,
  expectedProvider?: RuntimeProvider,
): RuntimeProvider | undefined {
  const explicitProvider = inferProviderFromModelPrefix(model);
  if (explicitProvider) {
    return isLocalBackendType(explicitProvider) ? explicitProvider : undefined;
  }
  if (expectedProvider) {
    return isLocalBackendType(expectedProvider) ? expectedProvider : undefined;
  }
  return resolveLocalProviderForModel(model);
}

function hasCachedReachableLocalBackend(): boolean {
  const cached = localBackendsProbe.peek();
  if (!cached) return false;
  for (const status of cached.values()) {
    if (status.reachable) return true;
  }
  return false;
}

async function discoverLocalModelsForAuxFallback(): Promise<void> {
  if (!hasCachedReachableLocalBackend()) return;
  await discoverAllLocalModels();
}

async function collectLocalFallbackCandidates(params: {
  params: AuxiliaryModelCallParams;
  modelHint?: string;
}): Promise<
  Array<{
    model: string;
    expectedProvider?: RuntimeProvider;
  }>
> {
  await discoverLocalModelsForAuxFallback();

  const candidates: Array<{
    model: string;
    expectedProvider?: RuntimeProvider;
  }> = [];
  const seen = new Set<string>();
  const pushCandidate = (
    model: string | undefined,
    expectedProvider?: RuntimeProvider,
  ): void => {
    const trimmed = model?.trim() ?? '';
    if (!trimmed) return;
    const provider = resolveLocalCandidateProvider(trimmed, expectedProvider);
    if (!provider) return;
    const explicitProvider = inferProviderFromModelPrefix(trimmed);
    const normalized = !explicitProvider
      ? normalizeAuxiliaryProviderModel({ provider, model: trimmed })
      : trimmed;
    const key = `${provider}:${normalized}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ model: normalized, expectedProvider: provider });
  };

  for (const provider of resolveLocalFallbackProviderOrder(params)) {
    pushCandidate(resolveDefaultAuxiliaryModelForProvider(provider), provider);
  }
  pushCandidate(params.params.fallbackModel);
  pushCandidate(params.modelHint);

  return candidates;
}

async function collectLocalFallbacks(params: {
  params: AuxiliaryModelCallParams;
  modelHint?: string;
  maxTokens?: number;
  stopAfterFirst?: boolean;
}): Promise<Array<{ context: AuxiliaryTextCallContext; modelHint: string }>> {
  const candidates = await collectLocalFallbackCandidates(params);
  const maxTokens = resolveFallbackMaxTokens(params.params, params.maxTokens);
  const contexts: Array<{
    context: AuxiliaryTextCallContext;
    modelHint: string;
  }> = [];

  for (const candidate of candidates) {
    try {
      const providerHint =
        candidate.expectedProvider ??
        inferProviderFromModelPrefix(candidate.model);
      if (
        providerHint &&
        isLocalBackendType(providerHint) &&
        !(await isFallbackProviderHealthy(providerHint))
      ) {
        continue;
      }
      const fallback = await resolveContextFromModel({
        task: params.params.task,
        model: candidate.model,
        agentId: params.params.agentId,
        chatbotId: params.params.fallbackChatbotId,
        enableRag: params.params.fallbackEnableRag ?? false,
        maxTokens,
        expectedProvider: candidate.expectedProvider,
      });
      if (!isLocalBackendType(fallback.provider)) continue;
      if (!(await isFallbackProviderHealthy(fallback.provider))) continue;
      contexts.push({ context: fallback, modelHint: candidate.model });
      if (params.stopAfterFirst) break;
    } catch {
      // Keep trying configured local candidates before falling back to remote.
    }
  }
  return contexts;
}

async function resolveLocalFallbackContext(params: {
  params: AuxiliaryModelCallParams;
  primaryError: unknown;
  modelHint?: string;
  primaryProvider?: RuntimeProvider;
  logMessage?: string;
  maxTokens?: number;
}): Promise<AuxiliaryTextCallContext | null> {
  const first = (
    await collectLocalFallbacks({
      params: params.params,
      modelHint: params.modelHint,
      maxTokens: params.maxTokens,
      stopAfterFirst: true,
    })
  )[0];
  if (!first) return null;
  logger.debug(
    {
      task: params.params.task,
      primaryProvider:
        params.primaryProvider || params.params.provider || 'auto',
      fallbackProvider: first.context.provider,
      modelHint: first.modelHint,
      primaryError: serializeAuxiliaryError(params.primaryError),
    },
    params.logMessage ??
      'Auxiliary provider resolution failed; using local model fallback',
  );
  return first.context;
}

async function withAuxiliaryFallbackChain(
  params: AuxiliaryModelCallParams,
  primaryError: unknown,
  modelHint?: string,
  primaryProvider?: RuntimeProvider,
  remoteLogMessage = 'Auxiliary provider resolution failed; using remote fallback',
  localLogMessage = 'Auxiliary provider resolution failed; using local model fallback',
  maxTokens?: number,
): Promise<AuxiliaryTextCallContext> {
  if (params.allowFallback === false) throw primaryError;
  // A disabled route or mismatched endpoint is a selection error. Never
  // reinterpret it as permission to send the prompt through a fallback.
  if (modelHint) {
    const selected = resolveProviderForModel(modelHint).id;
    if (
      isLocalBackendType(selected) &&
      primaryProvider &&
      primaryProvider !== selected
    )
      throw primaryError;
  }
  const localFallback = await resolveLocalFallbackContext({
    params,
    primaryError,
    modelHint,
    primaryProvider,
    logMessage: localLogMessage,
    maxTokens,
  });
  if (localFallback) return localFallback;

  try {
    return await resolveRemoteFallbackContext({
      params,
      primaryError,
      modelHint,
      primaryProvider,
      logMessage: remoteLogMessage,
      maxTokens,
    });
  } catch (fallbackError) {
    try {
      const sessionFallback = await resolveSessionFallbackContext({
        params,
        maxTokens,
      });
      if (sessionFallback) return sessionFallback;
    } catch (sessionFallbackError) {
      throw new Error(
        `${errorMessage(primaryError)} Remote fallback also failed: ${errorMessage(fallbackError)} Session fallback also failed: ${errorMessage(sessionFallbackError)}`,
      );
    }
    throw new Error(
      `${errorMessage(primaryError)} Remote fallback also failed: ${errorMessage(fallbackError)} No session fallback model available.`,
    );
  }
}

export async function resolveAuxiliaryFallbackContexts(params: {
  params: AuxiliaryModelCallParams;
  modelHint?: string;
  maxTokens?: number;
}): Promise<AuxiliaryTextCallContext[]> {
  const sessionFallback = await resolveSessionFallbackContext(params).catch(
    () => null,
  );
  const localFallbacks = await collectLocalFallbacks(params);
  const remoteFallbacks = await collectRemoteFallbacks(params);
  const contexts = [
    ...localFallbacks.map((entry) => entry.context),
    ...remoteFallbacks.contexts.map((entry) => entry.context),
    ...(sessionFallback ? [sessionFallback] : []),
  ];
  const seen = new Set<string>();
  return contexts.filter((context) => {
    const key = auxiliaryContextKey(context);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function resolveExplicitTextCallContextWithFallback(
  params: AuxiliaryModelCallParams,
): Promise<AuxiliaryTextCallContext | null> {
  try {
    return await resolveExplicitTextCallContext(params);
  } catch (error) {
    if (
      params.allowFallback === false ||
      error instanceof UnknownModelProviderError
    )
      throw error;
    return withAuxiliaryFallbackChain(
      params,
      error,
      params.model || params.fallbackModel,
      params.provider === 'auto' ? undefined : params.provider,
    );
  }
}

async function resolveTaskOverrideTextCallContext(
  params: AuxiliaryModelCallParams,
  requestedMaxTokens: number | undefined,
): Promise<AuxiliaryTextCallContext | null> {
  const taskOverride = await resolveTaskModelPolicy(params.task, {
    agentId: params.agentId,
    chatbotId: params.fallbackChatbotId,
    sessionModel: params.fallbackModel,
  });
  if (!taskOverride) return null;
  if (taskOverride.error) {
    return withAuxiliaryFallbackChain(
      params,
      new Error(`${params.task} is not configured: ${taskOverride.error}`),
      taskOverride.model,
      taskOverride.provider,
    );
  }
  if (!taskOverride.provider) return null;
  return buildResolvedContext({
    task: params.task,
    provider: taskOverride.provider,
    baseUrl: taskOverride.baseUrl?.trim() ?? '',
    apiKey: taskOverride.apiKey?.trim() ?? '',
    model: taskOverride.model.trim(),
    routingModel: taskOverride.routingModel,
    chatbotId: taskOverride.chatbotId?.trim() ?? '',
    enableRag: false,
    requestHeaders: taskOverride.requestHeaders,
    maxTokens: requestedMaxTokens ?? taskOverride.maxTokens,
  });
}

export async function resolveTextCallContext(
  params: AuxiliaryModelCallParams,
): Promise<AuxiliaryTextCallContext> {
  if (isAuxiliaryTaskDisabled(params.task)) {
    throw new Error(`${params.task} auxiliary model is disabled.`);
  }

  const requestedMaxTokens = normalizeMaxTokens(params.maxTokens);

  // 1. Respect explicit provider/model overrides first.
  const explicit = await resolveExplicitTextCallContextWithFallback(params);
  if (explicit) return explicit;

  // 2. Then prefer the configured auxiliary task model, if any.
  const taskOverride = await resolveTaskOverrideTextCallContext(
    params,
    requestedMaxTokens,
  );
  if (taskOverride) return taskOverride;
  if (params.allowFallback === false) {
    // An unconfigured task uses the caller's own model, never a provider chain.
    const ownModel = await resolveSessionFallbackContext({
      params,
      maxTokens: requestedMaxTokens,
    });
    if (ownModel) return ownModel;
    throw new Error(
      `${params.task} requires a configured auxiliary model when fallback is disabled.`,
    );
  }

  // 3. Auto-routed auxiliary calls prefer concrete, healthy local candidates
  // before any remote fallback/session model. The resolver only checks health
  // after it finds a local model candidate, avoiding unrelated backend probes.
  const preferredLocal =
    (
      await collectLocalFallbacks({
        params,
        maxTokens: requestedMaxTokens,
        stopAfterFirst: true,
      })
    )[0]?.context ?? null;
  if (preferredLocal) return preferredLocal;

  // 4. Then use the fixed remote auxiliary chain.
  try {
    return await resolveRemoteFallbackContext({
      params,
      primaryError: new Error(
        `${params.task} has no configured local auxiliary model.`,
      ),
      modelHint: params.fallbackModel,
      maxTokens: requestedMaxTokens,
    });
  } catch (remoteFallbackError) {
    const sessionFallback = await resolveSessionFallbackContext({
      params,
      maxTokens: requestedMaxTokens,
    });
    if (sessionFallback) return sessionFallback;
    throw remoteFallbackError;
  }
}
