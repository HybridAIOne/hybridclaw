/**
 * Anthropic (`anthropic`) credential resolution and gateway auxiliary Messages
 * API transport (`claude-cli` is rejected for host auxiliary calls).
 * NOT the worker transport (`container/src/providers/anthropic.ts`).
 */
import { chatContentText } from '@hybridclaw/shared/message-text';
import { extractResponseTextContent } from '@hybridclaw/shared/response-text';
import { DEFAULT_AGENT_ID } from '../agents/agent-types.js';
import {
  requireAnthropicApiKey,
  requireAnthropicClaudeCliCredential,
} from '../auth/anthropic-auth.js';
import { ANTHROPIC_BASE_URL, ANTHROPIC_METHOD } from '../config/config.js';
import type { ChatMessage } from '../types/api.js';
import {
  discoverAnthropicModels,
  getDiscoveredAnthropicModelContextWindow,
  getDiscoveredAnthropicModelMaxTokens,
} from './anthropic-discovery.js';
import {
  buildAnthropicSupportingHeaders,
  isAnthropicModel,
  isAnthropicOAuthToken,
  normalizeAnthropicBaseUrl,
  stripAnthropicModelPrefix,
} from './anthropic-utils.js';
import {
  type AuxiliaryRequestOptions,
  type AuxiliaryTextCallContext,
  type AuxiliaryTextResponse,
  createAuxiliaryTimeoutSignal,
  readAuxiliaryModelUsage,
  throwAuxiliaryResponseError,
  withAuxiliaryCoreRequestBody,
} from './auxiliary-http.js';
import { resolveModelContextWindowFallback } from './hybridai-models.js';
import type {
  AIProvider,
  ResolvedModelRuntimeCredentials,
  ResolveProviderRuntimeParams,
} from './types.js';

async function resolveAnthropicRuntimeCredentials(
  params: ResolveProviderRuntimeParams,
): Promise<ResolvedModelRuntimeCredentials> {
  const agentId = String(params.agentId || '').trim() || DEFAULT_AGENT_ID;
  await discoverAnthropicModels();
  if (ANTHROPIC_METHOD === 'claude-cli') {
    requireAnthropicClaudeCliCredential();
    return {
      provider: 'anthropic',
      providerMethod: 'claude-cli',
      model: params.model,
      apiKey: '',
      baseUrl: normalizeAnthropicBaseUrl(ANTHROPIC_BASE_URL),
      chatbotId: '',
      enableRag: false,
      requestHeaders: {},
      agentId,
      isLocal: false,
      contextWindow:
        getDiscoveredAnthropicModelContextWindow(params.model) ??
        resolveModelContextWindowFallback(params.model) ??
        undefined,
      maxTokens:
        getDiscoveredAnthropicModelMaxTokens(params.model) ?? undefined,
    };
  }

  const auth = requireAnthropicApiKey();
  return {
    provider: 'anthropic',
    providerMethod: 'api-key',
    model: params.model,
    apiKey: auth.apiKey,
    baseUrl: normalizeAnthropicBaseUrl(ANTHROPIC_BASE_URL),
    chatbotId: '',
    enableRag: false,
    requestHeaders: auth.headers,
    agentId,
    isLocal: false,
    contextWindow:
      getDiscoveredAnthropicModelContextWindow(params.model) ??
      resolveModelContextWindowFallback(params.model) ??
      undefined,
    maxTokens: getDiscoveredAnthropicModelMaxTokens(params.model) ?? undefined,
  };
}

export const anthropicProvider: AIProvider = {
  id: 'anthropic',
  matchesModel: isAnthropicModel,
  resolveRuntimeCredentials: resolveAnthropicRuntimeCredentials,
};

function buildAnthropicAuxiliaryMessages(messages: ChatMessage[]): {
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
} {
  const system: string[] = [];
  const anthropicMessages: Array<{
    role: 'user' | 'assistant';
    content: string;
  }> = [];

  for (const message of messages) {
    const content = chatContentText(message.content).trim();
    if (!content) continue;
    if (message.role === 'system') {
      system.push(content);
      continue;
    }
    anthropicMessages.push({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content,
    });
  }

  return {
    ...(system.length > 0 ? { system: system.join('\n\n') } : {}),
    messages:
      anthropicMessages.length > 0
        ? anthropicMessages
        : [{ role: 'user', content: 'Continue.' }],
  };
}

export async function callAnthropicTextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  if (context.providerMethod === 'claude-cli') {
    throw new Error(
      'Anthropic claude-cli is not supported for host auxiliary calls.',
    );
  }
  const anthropicMessages = buildAnthropicAuxiliaryMessages(messages);
  const body = withAuxiliaryCoreRequestBody(
    {
      model: stripAnthropicModelPrefix(context.model),
      ...anthropicMessages,
      max_tokens: context.maxTokens ?? 1024,
    },
    options,
  );
  const apiKey = context.apiKey.trim();
  const response = await fetch(
    `${normalizeAnthropicBaseUrl(context.baseUrl)}/messages`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(isAnthropicOAuthToken(apiKey)
          ? { Authorization: `Bearer ${apiKey}` }
          : { 'x-api-key': apiKey }),
        ...buildAnthropicSupportingHeaders({ apiKey }),
        ...(context.requestHeaders || {}),
      },
      body: JSON.stringify(body),
      signal: createAuxiliaryTimeoutSignal(options.timeoutMs),
    },
  );
  if (!response.ok) await throwAuxiliaryResponseError(response);

  const payload = (await response.json()) as {
    content?: unknown;
    usage?: unknown;
  };
  return {
    content: extractResponseTextContent(payload.content),
    usage: readAuxiliaryModelUsage(payload.usage),
  };
}
