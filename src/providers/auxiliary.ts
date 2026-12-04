/**
 * Gateway auxiliary model entry point — runs non-agent helper tasks (judges,
 * summaries, titles, second-opinion, routing) with routing-trace telemetry,
 * typed per-provider dispatch, and ordered fallback retries.
 *
 * Provider selection lives in `auxiliary-routing.ts`, and each provider module
 * (`hybridai.ts`, `anthropic.ts`, `openai.ts`, `local-ollama.ts`,
 * `openai-compat-text.ts`) owns its own HTTP text caller. NOT the worker-side
 * auxiliary router (`container/src/providers/auxiliary.ts`).
 */
import { withHybridAICorrelationHeaders } from '@hybridclaw/shared/hybridai-correlation-headers';
import { logger } from '../logger.js';
import type { ChatMessage } from '../types/api.js';
import {
  finishRoutingTraceAttempt,
  startRoutingTraceAttempt,
} from '../usage/routing-trace.js';
import { callAnthropicTextModel } from './anthropic.js';
import {
  type AuxiliaryModelCallParams,
  type AuxiliaryModelUsage,
  type AuxiliaryRequestOptions,
  type AuxiliaryTextCallContext,
  type AuxiliaryTextCaller,
  type AuxiliaryTextResponse,
  auxiliaryContextKey,
  errorMessage,
  type RuntimeProvider,
  serializeAuxiliaryError,
} from './auxiliary-http.js';
import {
  resolveAuxiliaryFallbackContexts,
  resolveTextCallContext,
} from './auxiliary-routing.js';
import { callHybridAITextModel } from './hybridai.js';
import { callOllamaTextModel } from './local-ollama.js';
import { callOpenAIResponsesTextModel } from './openai.js';
import { callOpenAICompatTextModel } from './openai-compat-text.js';
import { isLocalBackendType, type RuntimeProviderId } from './provider-ids.js';
import { isRecord } from './utils.js';

export type { AuxiliaryModelCallParams, AuxiliaryModelUsage };

const AUXILIARY_TEXT_CALLER_BY_PROVIDER = {
  hybridai: callHybridAITextModel,
  openai: callOpenAIResponsesTextModel,
  'openai-codex': callOpenAIResponsesTextModel,
  anthropic: callAnthropicTextModel,
  openrouter: callOpenAICompatTextModel,
  mistral: callOpenAICompatTextModel,
  huggingface: callOpenAICompatTextModel,
  gemini: callOpenAICompatTextModel,
  deepseek: callOpenAICompatTextModel,
  xai: callOpenAICompatTextModel,
  zai: callOpenAICompatTextModel,
  kimi: callOpenAICompatTextModel,
  minimax: callOpenAICompatTextModel,
  dashscope: callOpenAICompatTextModel,
  xiaomi: callOpenAICompatTextModel,
  kilo: callOpenAICompatTextModel,
  nebius: callOpenAICompatTextModel,
  ollama: callOllamaTextModel,
  lmstudio: callOpenAICompatTextModel,
  llamacpp: callOpenAICompatTextModel,
  vllm: callOpenAICompatTextModel,
  mlx: callOpenAICompatTextModel,
} satisfies Record<RuntimeProviderId, AuxiliaryTextCaller>;

function callAuxiliaryTextProvider(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const caller = AUXILIARY_TEXT_CALLER_BY_PROVIDER[context.provider];
  if (!caller) {
    throw new Error(
      `Unsupported auxiliary provider "${String(context.provider)}".`,
    );
  }
  return caller(context, messages, options);
}

function normalizeTemperature(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return value;
}

function normalizeTimeoutMs(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

function buildRequestOptions(
  params: AuxiliaryModelCallParams,
): AuxiliaryRequestOptions {
  return {
    task: params.task,
    tools: Array.isArray(params.tools) ? params.tools : [],
    temperature: normalizeTemperature(params.temperature),
    timeoutMs: normalizeTimeoutMs(params.timeoutMs),
    extraBody: isRecord(params.extraBody) ? { ...params.extraBody } : undefined,
  };
}

async function callAuxiliaryTextProviderWithLogging(
  params: AuxiliaryModelCallParams,
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const startedAt = Date.now();
  // Explicit no-fallback calls keep endpoint identity for pricing and telemetry.
  const traceModel =
    params.allowFallback === false && params.model
      ? params.model
      : context.model;
  const routingAttempt = startRoutingTraceAttempt(
    traceModel,
    'auxiliary',
    params.traceReason ?? params.task,
  );
  if (typeof logger.info === 'function') {
    logger.info(
      {
        task: params.task,
        provider: context.provider,
        model: context.model,
        messages: messages.length,
        tools: params.tools?.length ?? 0,
        maxTokens: context.maxTokens,
      },
      '[aux-model] call start',
    );
  }

  try {
    const response = await callAuxiliaryTextProvider(
      {
        ...context,
        requestHeaders: withHybridAICorrelationHeaders({
          provider: context.provider,
          sessionId: params.sessionId,
          agentId: params.agentId,
          requestHeaders: context.requestHeaders,
        }),
      },
      messages,
      options,
    );
    response.content = response.content.trim();
    if (!response.content) {
      throw new Error(`${params.task} returned an empty response.`);
    }
    finishRoutingTraceAttempt({
      model: traceModel,
      attempt: routingAttempt,
      status: 'success',
      durationMs: Date.now() - startedAt,
      ...response.usage,
    });
    if (typeof logger.info === 'function') {
      logger.info(
        {
          task: params.task,
          provider: context.provider,
          model: context.model,
          durationMs: Date.now() - startedAt,
          usage: response.usage,
        },
        '[aux-model] call success',
      );
    }
    return response;
  } catch (error) {
    finishRoutingTraceAttempt({
      model: traceModel,
      attempt: routingAttempt,
      status: 'error',
      durationMs: Date.now() - startedAt,
    });
    if (typeof logger.warn === 'function') {
      logger.warn(
        {
          task: params.task,
          provider: context.provider,
          model: context.model,
          durationMs: Date.now() - startedAt,
          error: serializeAuxiliaryError(error),
        },
        '[aux-model] call error',
      );
    }
    throw error;
  }
}

async function callAuxiliaryTextProviderWithFallback(
  params: AuxiliaryModelCallParams,
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<{
  context: AuxiliaryTextCallContext;
  response: AuxiliaryTextResponse;
}> {
  try {
    return {
      context,
      response: await callAuxiliaryTextProviderWithLogging(
        params,
        context,
        messages,
        options,
      ),
    };
  } catch (error) {
    if (
      params.allowFallback === false ||
      (params.provider && params.provider !== 'auto')
    ) {
      throw error;
    }
    const attempted = new Set([auxiliaryContextKey(context)]);
    const fallbackErrors: string[] = [];
    for (const fallbackContext of await resolveAuxiliaryFallbackContexts({
      params,
      modelHint: context.model,
      maxTokens: context.maxTokens,
    })) {
      const key = auxiliaryContextKey(fallbackContext);
      if (attempted.has(key)) continue;
      attempted.add(key);
      const log = isLocalBackendType(fallbackContext.provider)
        ? logger.debug.bind(logger)
        : logger.warn.bind(logger);
      log(
        {
          task: params.task,
          primaryProvider: context.provider,
          fallbackProvider: fallbackContext.provider,
          modelHint: fallbackContext.model,
          primaryModelHint: context.model,
          primaryError: serializeAuxiliaryError(error),
        },
        isLocalBackendType(fallbackContext.provider)
          ? 'Auxiliary provider call failed; using local model fallback'
          : 'Auxiliary provider call failed; using remote fallback',
      );
      try {
        return {
          context: fallbackContext,
          response: await callAuxiliaryTextProviderWithLogging(
            params,
            fallbackContext,
            messages,
            options,
          ),
        };
      } catch (fallbackError) {
        fallbackErrors.push(
          `${fallbackContext.provider}/${fallbackContext.model}: ${errorMessage(fallbackError)}`,
        );
        logger.warn(
          {
            task: params.task,
            fallbackProvider: fallbackContext.provider,
            modelHint: fallbackContext.model,
            error: serializeAuxiliaryError(fallbackError),
          },
          'Auxiliary fallback provider call failed; trying next fallback',
        );
      }
    }
    throw new Error(
      `${errorMessage(error)} Fallback chain failed: ${
        fallbackErrors.join('; ') || 'no fallback provider available'
      }`,
    );
  }
}

export async function callAuxiliaryModel(
  params: AuxiliaryModelCallParams,
): Promise<{
  provider: RuntimeProvider;
  model: string;
  content: string;
  usage?: AuxiliaryModelUsage;
}> {
  const options = buildRequestOptions(params);
  const initialContext = await resolveTextCallContext(params);
  const { context, response } = await callAuxiliaryTextProviderWithFallback(
    params,
    initialContext,
    Array.isArray(params.messages) ? params.messages : [],
    options,
  );
  return {
    provider: context.provider,
    model: context.model,
    content: response.content,
    ...(response.usage ? { usage: response.usage } : {}),
  };
}
