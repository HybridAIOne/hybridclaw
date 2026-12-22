import {
  fetchHybridAIDestination,
  hybridAIDestinationHeaders,
} from '@hybridclaw/shared/hybridai-destination';
import {
  buildHybridAIRequestBody,
  HYBRIDAI_ROUTED_MODEL_HEADERS,
} from '@hybridclaw/shared/provider-wire/hybridai-body';
import { extractResponseTextContent } from '@hybridclaw/shared/response-text';
import { DEFAULT_AGENT_ID } from '../agents/agent-types.js';
import { getHybridAIApiKey } from '../auth/hybridai-auth.js';
import { HYBRIDAI_BASE_URL, HYBRIDAI_ENABLE_RAG } from '../config/config.js';
import type { ChatMessage } from '../types/api.js';
import {
  type AuxiliaryRequestOptions,
  type AuxiliaryTextCallContext,
  type AuxiliaryTextResponse,
  buildAuxiliaryJsonHeaders,
  createAuxiliaryTimeoutSignal,
  readAuxiliaryModelUsage,
  throwAuxiliaryResponseError,
  withAuxiliaryCoreRequestBody,
} from './auxiliary-http.js';
import {
  discoverHybridAIModels,
  getDiscoveredHybridAIModelAdaptiveThinking,
  getDiscoveredHybridAIModelContextWindow,
  getDiscoveredHybridAIModelDestination,
  getDiscoveredHybridAIModelMaxTokens,
  getDiscoveredHybridAIModelReasoningEfforts,
} from './hybridai-discovery.js';
import type {
  AIProvider,
  ResolvedModelRuntimeCredentials,
  ResolveProviderRuntimeParams,
} from './types.js';
import { HYBRIDCLAW_USER_AGENT } from './user-agent.js';

function normalizeChatbotId(chatbotId: string | undefined): string {
  return String(chatbotId || '').trim();
}

async function resolveHybridAIRuntimeCredentials(
  params: ResolveProviderRuntimeParams,
): Promise<ResolvedModelRuntimeCredentials> {
  const chatbotId = normalizeChatbotId(params.chatbotId);
  const agentId = normalizeChatbotId(params.agentId) || DEFAULT_AGENT_ID;
  const enableRag = params.enableRag ?? HYBRIDAI_ENABLE_RAG;
  await discoverHybridAIModels();
  const adaptiveThinking = getDiscoveredHybridAIModelAdaptiveThinking(
    params.model,
  );
  return {
    provider: 'hybridai',
    model: params.model,
    apiKey: getHybridAIApiKey(),
    baseUrl: HYBRIDAI_BASE_URL,
    chatbotId,
    enableRag,
    requestHeaders: {
      'User-Agent': HYBRIDCLAW_USER_AGENT,
      ...hybridAIDestinationHeaders(
        getDiscoveredHybridAIModelDestination(params.model),
      ),
    },
    agentId,
    contextWindow:
      getDiscoveredHybridAIModelContextWindow(params.model) ?? undefined,
    maxTokens: getDiscoveredHybridAIModelMaxTokens(params.model) ?? undefined,
    ...(adaptiveThinking ? { modelBehavior: { adaptiveThinking: true } } : {}),
  };
}

export const hybridAIProvider: AIProvider = {
  id: 'hybridai',
  matchesModel: () => true,
  resolveRuntimeCredentials: resolveHybridAIRuntimeCredentials,
};

export async function callHybridAITextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const body = withAuxiliaryCoreRequestBody(
    buildHybridAIRequestBody({
      model: context.model,
      messages,
      chatbotId: context.chatbotId,
      enableRag: context.enableRag,
      tools: options.tools,
      reasoningEffort:
        options.task === 'routing_classifier' &&
        getDiscoveredHybridAIModelReasoningEfforts(context.model).includes(
          'none',
        )
          ? 'none'
          : undefined,
      maxTokens: context.maxTokens,
    }),
    options,
    context.provider,
  );

  const response = await fetchHybridAIDestination(
    `${context.baseUrl}/v1/chat/completions`,
    {
      method: 'POST',
      headers: buildAuxiliaryJsonHeaders({
        apiKey: context.apiKey,
        requestHeaders:
          options.task === 'routing_classifier'
            ? { ...context.requestHeaders, ...HYBRIDAI_ROUTED_MODEL_HEADERS }
            : context.requestHeaders,
      }),
      body: JSON.stringify(body),
      signal: createAuxiliaryTimeoutSignal(options.timeoutMs),
    },
    context.requestHeaders,
  );
  if (!response.ok) await throwAuxiliaryResponseError(response);

  const payload = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: unknown;
      };
    }>;
    usage?: unknown;
  };
  return {
    content: extractResponseTextContent(payload.choices?.[0]?.message?.content),
    usage: readAuxiliaryModelUsage(payload.usage),
  };
}
