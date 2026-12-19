/**
 * Auxiliary policies keep task budgets separate from model capacity and routing.
 * Explicit disables survive IPC; unknown image support retains endpoint negotiation.
 * Gateway callers retain endpoint names. Worker policies carry transport IDs and resolved URLs.
 */

import { errorMessage } from '@hybridclaw/shared/errors';
import { stripAdaptiveThinkingBehavior } from '@hybridclaw/shared/model-behavior';
import {
  DEFAULT_COMPRESSION_MAX_TOKENS,
  DEFAULT_VISION_MAX_TOKENS,
  resolveProviderRequestMaxTokens,
} from '@hybridclaw/shared/request-max-tokens';
import {
  DEFAULT_RUNTIME_CONFIG,
  getRuntimeConfig,
  type RuntimeAuxiliaryModelPolicyConfig,
  type RuntimeAuxiliaryProviderSelection,
  type RuntimeConfig,
} from '../config/runtime-config.js';
import { logger } from '../logger.js';
import {
  TASK_MODEL_KEYS,
  type TaskModelPolicies,
  type TaskModelPolicy,
} from '../types/models.js';
import { parsePositiveInteger } from '../utils/number-normalization.js';
import { resolveModelRuntimeCredentials } from './factory.js';
import {
  findLocalEndpointByName,
  splitLocalEndpointModel,
} from './local-endpoints.js';
import {
  canModelAcceptVisualMedia,
  findVisionCapableModel,
  getAvailableModelList,
  isModelVisionCapable,
} from './model-catalog.js';
import { discoverOpenRouterModels } from './openrouter-discovery.js';
import {
  inferProviderFromModelPrefix,
  isLocalBackendType,
  isRuntimeProviderId,
  providerModelPrefix,
  type RuntimeProviderId,
} from './provider-ids.js';

export type AuxiliaryTask =
  | keyof RuntimeConfig['auxiliaryModels']
  | 'routing_classifier';

type RuntimeProvider = RuntimeProviderId;
type TaskOverrideSuffix = 'MODEL' | 'PROVIDER';
type TaskOverrideSnapshot = Partial<
  Record<AuxiliaryTask, Partial<Record<TaskOverrideSuffix, string>>>
>;

const AUXILIARY_TASKS = Object.keys(
  DEFAULT_RUNTIME_CONFIG.auxiliaryModels,
) as AuxiliaryTask[];

const ENV_OVERRIDE_PREFIXES = ['AUXILIARY_', 'CONTEXT_'] as const;
export function normalizeMaxTokens(value: unknown): number | undefined {
  return parsePositiveInteger(value) ?? undefined;
}

function normalizeTaskProviderSelection(
  value: string | undefined,
): RuntimeAuxiliaryProviderSelection | undefined {
  const normalized = (value ?? '').trim().toLowerCase();
  if (
    normalized === 'auto' ||
    normalized === 'disabled' ||
    isRuntimeProviderId(normalized)
  ) {
    return normalized;
  }
  return undefined;
}

function readTaskOverrideSnapshot(): TaskOverrideSnapshot {
  const snapshot: TaskOverrideSnapshot = {};
  for (const task of AUXILIARY_TASKS) {
    const taskKey = task.toUpperCase();
    for (const suffix of ['MODEL', 'PROVIDER'] as const) {
      for (const prefix of ENV_OVERRIDE_PREFIXES) {
        const value =
          process.env[`${prefix}${taskKey}_${suffix}`]?.trim() ?? '';
        if (!value) continue;
        snapshot[task] = {
          ...(snapshot[task] || {}),
          [suffix]: value,
        };
        break;
      }
    }
  }
  return snapshot;
}

const TASK_OVERRIDE_SNAPSHOT = readTaskOverrideSnapshot();

function readTaskOverride(
  task: AuxiliaryTask,
  suffix: TaskOverrideSuffix,
): string | undefined {
  return TASK_OVERRIDE_SNAPSHOT[task]?.[suffix];
}

function getConfiguredTaskSelection(
  task: AuxiliaryTask,
): RuntimeAuxiliaryModelPolicyConfig {
  // Routing owns this task's model and enablement; unrelated auxiliary settings do not apply.
  if (task === 'routing_classifier')
    return { provider: 'auto', model: '', maxTokens: 120 };
  return getRuntimeConfig().auxiliaryModels[task];
}

function getSelectedTaskProvider(
  task: AuxiliaryTask,
): RuntimeAuxiliaryProviderSelection {
  const override = normalizeTaskProviderSelection(
    readTaskOverride(task, 'PROVIDER'),
  );
  if (override) return override;
  return getConfiguredTaskSelection(task).provider;
}

export function isAuxiliaryTaskDisabled(task: AuxiliaryTask): boolean {
  return getSelectedTaskProvider(task) === 'disabled';
}

function getSelectedTaskModel(task: AuxiliaryTask): string {
  const override = readTaskOverride(task, 'MODEL');
  if (override) return override;
  return getConfiguredTaskSelection(task).model.trim();
}

function selectFirstNonEmpty(values: string[]): string | undefined {
  return values.find((value) => value.trim())?.trim();
}

export function resolveDefaultAuxiliaryModelForProvider(
  provider: RuntimeProvider,
): string | undefined {
  const config = getRuntimeConfig();
  const discoveredModels = getAvailableModelList(provider);

  if (provider === 'hybridai') {
    return selectFirstNonEmpty([...discoveredModels, 'gpt-4.1-mini']);
  }

  if (provider === 'openai-codex') {
    return selectFirstNonEmpty(discoveredModels);
  }

  if (provider === 'openrouter') {
    if (!config.openrouter.enabled) return undefined;
    return selectFirstNonEmpty([
      ...discoveredModels,
      'openrouter/anthropic/claude-sonnet-4',
    ]);
  }

  if (provider === 'mistral') {
    if (!config.mistral.enabled) return undefined;
    return selectFirstNonEmpty([
      ...discoveredModels,
      'mistral/mistral-large-latest',
    ]);
  }

  if (provider === 'huggingface') {
    if (!config.huggingface.enabled) return undefined;
    return selectFirstNonEmpty([
      ...discoveredModels,
      'huggingface/meta-llama/Llama-3.1-8B-Instruct',
    ]);
  }

  return selectFirstNonEmpty(discoveredModels);
}

export function normalizeAuxiliaryProviderModel(params: {
  provider: RuntimeProvider;
  model: string;
}): string {
  const trimmed = params.model.trim();
  if (!trimmed) {
    return resolveDefaultAuxiliaryModelForProvider(params.provider) || '';
  }

  const selection = splitLocalEndpointModel(trimmed);
  const endpoint = selection && findLocalEndpointByName(selection.endpointName);
  if (endpoint) {
    if (!endpoint.enabled || endpoint.type !== params.provider) {
      throw new Error(
        `Endpoint "${endpoint.name}" is unavailable for provider "${params.provider}".`,
      );
    }
    return trimmed;
  }
  const explicitPrefix = inferProviderFromModelPrefix(trimmed);
  if (params.provider === 'hybridai') {
    if (explicitPrefix) {
      throw new Error(
        `hybridai provider override cannot be used with provider-prefixed model "${trimmed}".`,
      );
    }
    return trimmed;
  }

  if (
    params.provider === 'openrouter' &&
    explicitPrefix !== 'openrouter' &&
    !isLocalBackendType(explicitPrefix ?? '')
  ) {
    return `${providerModelPrefix('openrouter')}${trimmed}`;
  }

  if (explicitPrefix && explicitPrefix !== params.provider) {
    throw new Error(
      `${params.provider} provider override cannot be used with model "${trimmed}".`,
    );
  }
  if (explicitPrefix === params.provider) return trimmed;
  return `${providerModelPrefix(params.provider)}${trimmed}`;
}

async function selectTierVisionModel(models: string[]): Promise<string> {
  let unknown: string | undefined;
  for (const candidate of models) {
    if (!(await canModelAcceptVisualMedia(candidate))) continue;
    if (isModelVisionCapable(candidate)) return candidate;
    unknown ??= candidate;
  }
  if (unknown) return unknown;
  throw new Error(
    'No model in the configured auxiliary tier supports vision/image inputs.',
  );
}

async function selectSessionVisionModel(sessionModel: string): Promise<string> {
  if (await canModelAcceptVisualMedia(sessionModel)) return sessionModel;
  const discovered = await discoverOpenRouterModels();
  if (await canModelAcceptVisualMedia(sessionModel)) return sessionModel;
  const fallback = findVisionCapableModel(sessionModel);
  if (!fallback || !(await canModelAcceptVisualMedia(fallback))) {
    logger.warn(
      {
        task: 'vision',
        sessionModel,
        openrouterDiscoveredModels: discovered.length,
      },
      'Session model lacks vision support and no capable fallback model is available',
    );
    throw new Error(
      `Session model "${sessionModel}" does not support vision/image inputs, ` +
        'and no vision-capable fallback model is available.',
    );
  }
  logger.info(
    { task: 'vision', sessionModel, visionFallback: fallback },
    'Session model lacks vision support; routing vision task to capable model',
  );
  return fallback;
}

export async function resolveTaskModelPolicy(
  task: AuxiliaryTask,
  params: {
    agentId?: string;
    chatbotId?: string;
    /** The session/fallback model that would be used if no task override is
     *  configured.  For the `vision` task this is checked for vision capability
     *  so the router can substitute a capable model when necessary. */
    sessionModel?: string;
  } = {},
): Promise<(TaskModelPolicy & { routingModel?: string }) | undefined> {
  const configured = getConfiguredTaskSelection(task);
  const providerSelection = getSelectedTaskProvider(task);
  const maxTokens =
    normalizeMaxTokens(configured.maxTokens) ??
    (task === 'vision'
      ? DEFAULT_VISION_MAX_TOKENS
      : task === 'compression'
        ? DEFAULT_COMPRESSION_MAX_TOKENS
        : undefined);
  if (providerSelection === 'disabled') {
    return { model: '', error: `${task} auxiliary model is disabled.` };
  }

  let model = getSelectedTaskModel(task);
  try {
    if (providerSelection === 'auto' && !model) {
      const routing = getRuntimeConfig().routing;
      const candidates = routing.enabled ? routing.tiers[0]?.models : undefined;
      if (candidates?.length) {
        model = candidates[0];
        if (task === 'vision') model = await selectTierVisionModel(candidates);
      } else {
        if (!maxTokens || !params.sessionModel) return undefined;
        model = params.sessionModel;
        if (task === 'vision') model = await selectSessionVisionModel(model);
      }
    } else {
      if (providerSelection !== 'auto') {
        model = normalizeAuxiliaryProviderModel({
          provider: providerSelection,
          model,
        });
      }
      if (!model) {
        throw new Error(
          `Provider "${providerSelection}" is selected for task "${task}", but no default model is configured.`,
        );
      }
      if (task === 'vision' && !(await canModelAcceptVisualMedia(model))) {
        throw new Error(
          `Model "${model}" does not support vision/image inputs.`,
        );
      }
    }
    const expectedProvider =
      providerSelection === 'auto'
        ? inferProviderFromModelPrefix(model)
        : providerSelection;
    const resolved = await resolveModelRuntimeCredentials({
      model,
      chatbotId: params.chatbotId,
      enableRag: false,
      agentId: params.agentId,
    });
    if (expectedProvider && resolved.provider !== expectedProvider) {
      throw new Error(
        `Provider "${expectedProvider}" is not available for model "${model}".`,
      );
    }
    return {
      provider: resolved.provider,
      providerMethod: resolved.providerMethod,
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      requestHeaders: { ...resolved.requestHeaders },
      isLocal: resolved.isLocal,
      contextWindow: resolved.contextWindow,
      modelBehavior: stripAdaptiveThinkingBehavior(resolved.modelBehavior),
      thinkingFormat: resolved.thinkingFormat,
      model: resolved.model || model,
      routingModel: resolved.routingModel,
      chatbotId: resolved.chatbotId,
      maxTokens:
        maxTokens !== undefined
          ? Math.min(
              maxTokens,
              normalizeMaxTokens(resolved.maxTokens) ?? maxTokens,
            )
          : resolveProviderRequestMaxTokens({
              model,
              discoveredMaxTokens: resolved.maxTokens,
            }),
    };
  } catch (err) {
    logger.warn(
      {
        task,
        provider: providerSelection,
        model,
        err,
      },
      'Failed to resolve auxiliary task model policy',
    );
    return {
      provider:
        providerSelection === 'auto'
          ? inferProviderFromModelPrefix(model)
          : providerSelection,
      model,
      maxTokens,
      error: errorMessage(err),
    };
  }
}

export async function resolveTaskModelPolicies(
  params: { agentId?: string; chatbotId?: string; sessionModel?: string } = {},
): Promise<TaskModelPolicies | undefined> {
  const taskModels: TaskModelPolicies = {};
  for (const task of TASK_MODEL_KEYS) {
    const policy = await resolveTaskModelPolicy(task, params);
    if (policy) {
      const { routingModel: _, ...workerPolicy } = policy;
      taskModels[task] = workerPolicy;
    }
  }
  return Object.keys(taskModels).length > 0 ? taskModels : undefined;
}
