/**
 * Shared types and HTTP/usage primitives for gateway auxiliary text calls.
 *
 * Each provider module (`hybridai.ts`, `anthropic.ts`, `openai.ts`,
 * `local-ollama.ts`, `openai-compat-text.ts`) implements `AuxiliaryTextCaller`
 * using these helpers, while `auxiliary.ts` dispatches via a typed
 * `Record<RuntimeProviderId, AuxiliaryTextCaller>` table. Never performs I/O
 * or provider selection itself.
 */

import { errorMessage } from '@hybridclaw/shared/errors';
import { readProviderCacheUsage } from '@hybridclaw/shared/provider-cache-usage';
import { mistral5Size } from '@hybridclaw/shared/provider-wire/mistral';
import type { ChatMessage } from '../types/api.js';
import type { RuntimeProviderId } from './provider-ids.js';
import type { AuxiliaryTask } from './task-routing.js';
import { isRecord } from './utils.js';

export type AuxiliaryTextTask = Exclude<AuxiliaryTask, 'vision'>;
export type RuntimeProvider = RuntimeProviderId;

export interface AuxiliaryTextCallContext {
  provider: RuntimeProvider;
  providerMethod?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  routingModel?: string;
  chatbotId: string;
  enableRag: boolean;
  requestHeaders?: Record<string, string>;
  maxTokens?: number;
}

export interface AuxiliaryToolSchemaProperty {
  type: string | string[];
  description?: string;
  items?: AuxiliaryToolSchemaProperty;
  properties?: Record<string, AuxiliaryToolSchemaProperty>;
  required?: string[];
  enum?: string[];
  minItems?: number;
  maxItems?: number;
}

export interface AuxiliaryToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, AuxiliaryToolSchemaProperty>;
      required: string[];
    };
  };
}

export interface AuxiliaryRequestOptions {
  task: AuxiliaryTextTask;
  tools: AuxiliaryToolDefinition[];
  temperature?: number;
  timeoutMs?: number;
  extraBody?: Record<string, unknown>;
}

export interface AuxiliaryModelCallParams {
  task: AuxiliaryTextTask;
  traceReason?: string;
  messages: ChatMessage[];
  fallbackModel?: string;
  fallbackChatbotId?: string;
  fallbackEnableRag?: boolean;
  fallbackMaxTokens?: number;
  agentId?: string;
  /** The conversation this call serves; HybridAI files the call there. */
  sessionId?: string;
  provider?: RuntimeProvider | 'auto';
  model?: string;
  tools?: AuxiliaryToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  extraBody?: Record<string, unknown>;
  allowFallback?: boolean;
}

export interface AuxiliaryModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

export interface AuxiliaryTextResponse {
  content: string;
  usage?: AuxiliaryModelUsage;
}

export type AuxiliaryTextCaller = (
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
) => Promise<AuxiliaryTextResponse>;

export function auxiliaryContextKey(context: AuxiliaryTextCallContext): string {
  return `${context.provider}:${context.baseUrl}:${context.model}`;
}

export function serializeAuxiliaryError(
  error: unknown,
): Record<string, unknown> {
  const details: Record<string, unknown> = {
    message: errorMessage(error),
  };

  if (error instanceof Error) {
    details.type = error.name || error.constructor.name || 'Error';
    if ('code' in error && typeof error.code === 'string') {
      details.code = error.code;
    }
    if (error.cause !== undefined) {
      details.cause = errorMessage(error.cause);
    }
    return details;
  }

  if (!isRecord(error)) return details;

  for (const key of ['type', 'name', 'code', 'status', 'statusCode']) {
    const value = error[key];
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      details[key] = value;
    }
  }

  return details;
}

function readFiniteNumber(values: unknown[]): number | undefined {
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const parsed = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

export function readAuxiliaryModelUsage(
  value: unknown,
): AuxiliaryModelUsage | undefined {
  if (!isRecord(value)) return undefined;

  const inputTokens = readFiniteNumber([
    value.inputTokens,
    value.input_tokens,
    value.promptTokens,
    value.prompt_tokens,
  ]);
  const outputTokens = readFiniteNumber([
    value.outputTokens,
    value.output_tokens,
    value.completionTokens,
    value.completion_tokens,
  ]);
  const totalTokens =
    readFiniteNumber([value.totalTokens, value.total_tokens]) ??
    (inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens + outputTokens
      : undefined);
  const { cacheReadTokens, cacheWriteTokens } = readProviderCacheUsage(value);
  const costUsd = readFiniteNumber([value.costUsd, value.cost_usd]);

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined &&
    costUsd === undefined
  ) {
    return undefined;
  }

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

export function buildAuxiliaryJsonHeaders(params: {
  apiKey?: string;
  requestHeaders?: Record<string, string>;
  includeAuthorization?: boolean;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const apiKey = params.apiKey?.trim() ?? '';
  if (params.includeAuthorization !== false && apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return {
    ...headers,
    ...(params.requestHeaders || {}),
  };
}

export function createAuxiliaryTimeoutSignal(
  timeoutMs: number | undefined,
): AbortSignal | undefined {
  return timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
}

export async function throwAuxiliaryResponseError(
  response: Response,
): Promise<never> {
  throw new Error(
    `Auxiliary provider call failed with ${response.status}: ${await response.text()}`,
  );
}

export function withAuxiliaryCoreRequestBody(
  coreBody: Record<string, unknown>,
  options: AuxiliaryRequestOptions,
  provider?: RuntimeProvider,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ...(options.extraBody || {}),
    ...coreBody,
  };
  if (
    (provider === 'mistral' || provider === 'hybridai') &&
    typeof body.model === 'string' &&
    mistral5Size(body.model)
  ) {
    delete body.temperature;
    delete body.top_p;
    if (options.task === 'routing_classifier') body.reasoning_effort = 'low';
  } else if (options.temperature !== undefined)
    body.temperature = options.temperature;
  return body;
}
