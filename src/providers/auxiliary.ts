/**
 * Gateway auxiliary model entry point — runs non-agent helper tasks (judges,
 * summaries, titles, second-opinion, routing) with routing-trace telemetry and
 * ordered fallback retries.
 *
 * Provider selection lives in `auxiliary-routing.ts` and HTTP transports live
 * in `auxiliary-transport.ts`. NOT the worker-side auxiliary router
 * (`container/src/providers/auxiliary.ts`).
 */
import { withHybridAICorrelationHeaders } from '@hybridclaw/shared/hybridai-correlation-headers';
import { logger } from '../logger.js';
import type { ChatMessage } from '../types/api.js';
import {
  finishRoutingTraceAttempt,
  startRoutingTraceAttempt,
} from '../usage/routing-trace.js';
import {
  resolveAuxiliaryFallbackContexts,
  resolveTextCallContext,
} from './auxiliary-routing.js';
import { callAuxiliaryTextProvider } from './auxiliary-transport.js';
import {
  type AuxiliaryModelCallParams,
  type AuxiliaryModelUsage,
  type AuxiliaryRequestOptions,
  type AuxiliaryTextCallContext,
  type AuxiliaryTextResponse,
  auxiliaryContextKey,
  errorMessage,
  type RuntimeProvider,
  serializeAuxiliaryError,
} from './auxiliary-types.js';
import { isLocalBackendType } from './provider-ids.js';
import { isRecord } from './utils.js';

export type { AuxiliaryModelCallParams, AuxiliaryModelUsage };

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
