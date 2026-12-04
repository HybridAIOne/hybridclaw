/**
 * Ollama `/api/chat` wire codec — the one URL normalizer and request-body
 * builder shared by the worker Ollama provider and the gateway auxiliary
 * client, so multimodal images, tool calls, and `num_ctx`/`num_predict`
 * options stay identical across both paths.
 *
 * Pure: fetch, streaming NDJSON decoding, thinking extraction, and retry
 * handling stay with each caller's transport.
 */
import type { ChatMessage } from '@hybridclaw/contracts/agent-io';
import { chatContentText } from '../message-text.ts';
import { isRecord } from '../primitive-values.ts';
import { stripProviderPrefix } from './model-names.ts';

export interface OllamaChatMessage {
  role: string;
  content: string;
  images?: string[];
  tool_name?: string;
  tool_calls?: Array<{
    function: {
      name: string;
      arguments: Record<string, unknown>;
    };
  }>;
}

export interface OllamaChatRequestParams {
  model: string;
  messages: ChatMessage[];
  tools?: unknown[];
  stream: boolean;
  maxTokens?: number;
  contextWindow?: number;
  temperature?: number;
  extraBody?: Record<string, unknown>;
}

export function normalizeOllamaBaseUrl(baseUrl: string): string {
  return String(baseUrl || '')
    .trim()
    .replace(/\/+$/g, '')
    .replace(/\/v1$/i, '');
}

function extractDataUriImagePayload(url: string): string | null {
  const match = String(url || '').match(
    /^data:[^;]+;base64,([A-Za-z0-9+/=]+)$/i,
  );
  return match?.[1] || null;
}

function convertToolCallArguments(
  rawArguments: string,
): Record<string, unknown> {
  try {
    const parsed = JSON.parse(rawArguments) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function convertOllamaMessage(
  message: ChatMessage,
  toolNamesByCallId: ReadonlyMap<string, string>,
): OllamaChatMessage {
  const converted: OllamaChatMessage = {
    role: message.role,
    content: chatContentText(message.content),
  };
  if (message.role === 'tool' && message.tool_call_id) {
    converted.tool_name = toolNamesByCallId.get(message.tool_call_id);
  }

  if (Array.isArray(message.content)) {
    const images = message.content
      .filter((part) => part.type === 'image_url')
      .map((part) => extractDataUriImagePayload(part.image_url.url))
      .filter((value): value is string => Boolean(value));
    if (images.length > 0) {
      converted.images = images;
    }
  }

  if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
    converted.tool_calls = message.tool_calls.map((toolCall) => ({
      function: {
        name: toolCall.function.name,
        arguments: convertToolCallArguments(toolCall.function.arguments),
      },
    }));
  }

  return converted;
}

export function buildOllamaChatRequestBody(
  params: OllamaChatRequestParams,
): Record<string, unknown> {
  const { options: rawExtraOptions, ...extraBody } = params.extraBody ?? {};
  const extraOptions = isRecord(rawExtraOptions) ? rawExtraOptions : undefined;
  const toolNamesByCallId = new Map<string, string>();
  const request: Record<string, unknown> = {
    ...extraBody,
    model: stripProviderPrefix(params.model, 'ollama'),
    messages: params.messages.map((message) => {
      if (message.role === 'assistant') {
        for (const call of message.tool_calls || []) {
          toolNamesByCallId.set(call.id, call.function.name);
        }
      }
      return convertOllamaMessage(message, toolNamesByCallId);
    }),
    stream: params.stream,
  };
  if (Array.isArray(params.tools) && params.tools.length > 0) {
    request.tools = params.tools;
  }

  const options: Record<string, unknown> = {};
  // Without num_ctx Ollama runs at its server default of a few thousand tokens
  // and silently drops the start of longer prompts. Both worker and auxiliary
  // calls send the same resolved window so Ollama never reloads the model.
  if (
    typeof params.contextWindow === 'number' &&
    Number.isFinite(params.contextWindow) &&
    params.contextWindow > 0
  ) {
    options.num_ctx = Math.floor(params.contextWindow);
  }
  if (extraOptions) {
    Object.assign(options, extraOptions);
  }
  if (
    typeof params.maxTokens === 'number' &&
    Number.isFinite(params.maxTokens) &&
    params.maxTokens > 0
  ) {
    options.num_predict = Math.floor(params.maxTokens);
  }
  if (
    typeof params.temperature === 'number' &&
    Number.isFinite(params.temperature) &&
    params.temperature >= 0
  ) {
    options.temperature = params.temperature;
  }
  if (Object.keys(options).length > 0) {
    request.options = options;
  }
  return request;
}
