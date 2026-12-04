/**
 * Internal types and error/key helpers shared across the gateway auxiliary
 * entry point (`auxiliary.ts`), routing (`auxiliary-routing.ts`), and provider
 * transports (`auxiliary-transport.ts`).
 *
 * Pure definitions: never performs I/O, provider lookup, or network calls.
 */
import type { ChatMessage } from '../types/api.js';
import type { RuntimeProviderId } from './provider-ids.js';
import type { AuxiliaryTask } from './task-routing.js';
import { formatUnknownError, isRecord } from './utils.js';

export type AuxiliaryTextTask = Exclude<AuxiliaryTask, 'vision'>;
export type RuntimeProvider = RuntimeProviderId;

export interface AuxiliaryTextCallContext {
  provider: RuntimeProvider;
  providerMethod?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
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

export function auxiliaryContextKey(context: AuxiliaryTextCallContext): string {
  return `${context.provider}:${context.baseUrl}:${context.model}`;
}

export function errorMessage(error: unknown): string {
  return formatUnknownError(error);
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
