/**
 * Ollama transport uses the selected endpoint and its own model metadata.
 * The native chat API receives a bare model ID, while routing retains the name.
 */
import {
  normalizeModelBehavior,
  resolveModelBehavior,
} from '@hybridclaw/shared/model-behavior';
import {
  buildOllamaChatRequestBody,
  normalizeOllamaBaseUrl,
} from '@hybridclaw/shared/provider-wire/ollama-chat';
import { extractResponseTextContent } from '@hybridclaw/shared/response-text';
import {
  LOCAL_OLLAMA_BASE_URL,
  LOCAL_OLLAMA_MODEL_BEHAVIOR,
} from '../config/config.js';
import type { ChatMessage } from '../types/api.js';
import {
  type AuxiliaryRequestOptions,
  type AuxiliaryTextCallContext,
  type AuxiliaryTextResponse,
  buildAuxiliaryJsonHeaders,
  createAuxiliaryTimeoutSignal,
  readAuxiliaryModelUsage,
  throwAuxiliaryResponseError,
} from './auxiliary-http.js';
import {
  defaultOllamaContextWindow,
  getLocalModelInfo,
  resolveOllamaApiBase,
} from './local-discovery.js';
import { resolveLocalEndpointForModel } from './local-endpoints.js';
import { stripProviderPrefix } from './model-names.js';
import { providerModelPrefix } from './provider-ids.js';
import { normalizeAgentId } from './provider-utils.js';
import type {
  AIProvider,
  ResolvedModelRuntimeCredentials,
  ResolveProviderRuntimeParams,
} from './types.js';
import { isRecord } from './utils.js';

const OLLAMA_MODEL_PREFIX = providerModelPrefix('ollama');

async function resolveOllamaRuntimeCredentials(
  params: ResolveProviderRuntimeParams,
): Promise<ResolvedModelRuntimeCredentials> {
  const selection = resolveLocalEndpointForModel(params.model, 'ollama');
  const endpoint = selection?.endpoint;
  const modelName =
    selection?.modelId ?? stripProviderPrefix(params.model, 'ollama');
  const modelInfo = getLocalModelInfo(params.model);
  const explicitBehavior = normalizeModelBehavior(
    endpoint?.modelBehavior ||
      modelInfo?.modelBehavior ||
      LOCAL_OLLAMA_MODEL_BEHAVIOR,
  );
  const thinkingFormat =
    explicitBehavior?.thinkingFormat || modelInfo?.thinkingFormat;
  const modelBehavior = resolveModelBehavior({
    model: modelName,
    configured: {
      ...(explicitBehavior || {}),
      ...(thinkingFormat ? { thinkingFormat } : {}),
    },
  });
  const agentId = normalizeAgentId(params.agentId);
  return {
    provider: 'ollama',
    model: `ollama/${modelName}`,
    ...(endpoint ? { routingModel: params.model } : {}),
    apiKey: endpoint?.apiKey || '',
    baseUrl: resolveOllamaApiBase(endpoint?.baseUrl || LOCAL_OLLAMA_BASE_URL),
    chatbotId: '',
    enableRag: false,
    requestHeaders: endpoint?.apiKey
      ? { Authorization: `Bearer ${endpoint.apiKey}` }
      : {},
    agentId,
    isLocal: true,
    contextWindow: modelInfo?.contextWindow ?? defaultOllamaContextWindow(),
    thinkingFormat: modelBehavior?.thinkingFormat,
    modelBehavior,
  };
}

export const ollamaProvider: AIProvider = {
  id: 'ollama',
  matchesModel(model: string): boolean {
    const normalized = String(model || '').trim();
    if (!normalized) return false;
    if (normalized.toLowerCase().startsWith(OLLAMA_MODEL_PREFIX)) return true;
    if (resolveLocalEndpointForModel(normalized, 'ollama')) return true;
    return getLocalModelInfo(normalized)?.backend === 'ollama';
  },
  resolveRuntimeCredentials: resolveOllamaRuntimeCredentials,
};

export async function callOllamaTextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const { options: extraBodyOptions, ...extraBody } = options.extraBody ?? {};
  const body = buildOllamaChatRequestBody({
    model: context.model,
    messages,
    tools: options.tools,
    stream: false,
    contextWindow:
      getLocalModelInfo(context.routingModel ?? context.model)?.contextWindow ??
      defaultOllamaContextWindow(),
    maxTokens: context.maxTokens,
    temperature: options.temperature,
    extraOptions: isRecord(extraBodyOptions)
      ? { ...extraBodyOptions }
      : undefined,
    extraBody,
  });

  const response = await fetch(
    `${normalizeOllamaBaseUrl(context.baseUrl)}/api/chat`,
    {
      method: 'POST',
      headers: buildAuxiliaryJsonHeaders({
        requestHeaders: context.requestHeaders,
        includeAuthorization: false,
      }),
      body: JSON.stringify(body),
      signal: createAuxiliaryTimeoutSignal(options.timeoutMs),
    },
  );
  if (!response.ok) await throwAuxiliaryResponseError(response);

  const payload = (await response.json()) as {
    message?: {
      content?: unknown;
    };
    prompt_eval_count?: unknown;
    eval_count?: unknown;
  };
  return {
    content: extractResponseTextContent(payload.message?.content),
    usage: readAuxiliaryModelUsage({
      inputTokens: payload.prompt_eval_count,
      outputTokens: payload.eval_count,
    }),
  };
}
