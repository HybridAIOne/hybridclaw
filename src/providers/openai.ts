/**
 * OpenAI API (`openai`) and Codex (`openai-codex`) credential resolution and
 * gateway auxiliary Responses API transport.
 *
 * Translates chat-completions `response_format` hints into Responses API
 * `text.format` so judge/structured auxiliary calls work cleanly on `/responses`.
 * NOT the worker transport (`container/src/providers/openai-codex.ts`).
 */
import {
  adaptResponsesPayload,
  buildResponsesRequestBody,
  buildResponsesStreamResponse,
  consumeResponsesStreamEvent,
  createResponsesStreamState,
  type ResponsesCompletion,
} from '@hybridclaw/shared/provider-wire/codex-responses';
import { readServerSentEvents } from '@hybridclaw/shared/provider-wire/server-sent-events';
import { extractResponseTextContent } from '@hybridclaw/shared/response-text';
import { resolveCodexCredentials } from '../auth/codex-auth.js';
import {
  CODEX_BASE_URL,
  OPENAI_API_KEY,
  OPENAI_BASE_URL,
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
import { resolveStaticModelCatalogMetadata } from './model-metadata.js';
import { readProviderApiKey } from './provider-api-key-utils.js';
import { providerModelPrefix } from './provider-ids.js';
import { createModelMatcher, normalizeAgentId } from './provider-utils.js';
import type {
  AIProvider,
  ResolvedModelRuntimeCredentials,
  ResolveProviderRuntimeParams,
} from './types.js';
import { isRecord, normalizeBaseUrl } from './utils.js';

export const OPENAI_MODEL_PREFIX = providerModelPrefix('openai');
export const OPENAI_CODEX_MODEL_PREFIX = providerModelPrefix('openai-codex');

export const isOpenAIModel = createModelMatcher(OPENAI_MODEL_PREFIX);
export const isOpenAICodexModel = createModelMatcher(OPENAI_CODEX_MODEL_PREFIX);

export function readOpenAIAPIKey(opts?: { required?: boolean }): string {
  return readProviderApiKey(
    () => [process.env.OPENAI_API_KEY, OPENAI_API_KEY],
    'OPENAI_API_KEY',
    opts,
  );
}

async function resolveOpenAIAPIRuntimeCredentials(
  params: ResolveProviderRuntimeParams,
): Promise<ResolvedModelRuntimeCredentials> {
  const metadata = resolveStaticModelCatalogMetadata(params.model);
  return {
    provider: 'openai',
    providerMethod: 'api-key',
    model: params.model,
    apiKey: readOpenAIAPIKey({ required: true }),
    baseUrl: normalizeBaseUrl(OPENAI_BASE_URL),
    chatbotId: '',
    enableRag: false,
    requestHeaders: {},
    agentId: normalizeAgentId(params.agentId),
    isLocal: false,
    contextWindow: metadata.contextWindow ?? undefined,
    maxTokens: metadata.maxTokens ?? undefined,
  };
}

export const openAIAPIProvider: AIProvider = {
  id: 'openai',
  matchesModel: isOpenAIModel,
  resolveRuntimeCredentials: resolveOpenAIAPIRuntimeCredentials,
};

async function resolveOpenAIRuntimeCredentials(
  params: ResolveProviderRuntimeParams,
): Promise<ResolvedModelRuntimeCredentials> {
  const codex = await resolveCodexCredentials();
  const agentId = normalizeAgentId(params.agentId);
  return {
    provider: 'openai-codex',
    model: params.model,
    apiKey: codex.apiKey,
    baseUrl: (
      process.env.HYBRIDCLAW_CODEX_BASE_URL ||
      CODEX_BASE_URL ||
      codex.baseUrl
    )
      .trim()
      .replace(/\/+$/g, ''),
    chatbotId: '',
    enableRag: false,
    requestHeaders: { ...codex.headers },
    agentId,
    accountId: codex.accountId,
  };
}

export const openAIProvider: AIProvider = {
  id: 'openai-codex',
  matchesModel: isOpenAICodexModel,
  resolveRuntimeCredentials: resolveOpenAIRuntimeCredentials,
};

function translateResponseFormatToResponsesText(
  responseFormat: unknown,
): Record<string, unknown> | undefined {
  if (!isRecord(responseFormat) || typeof responseFormat.type !== 'string') {
    return undefined;
  }
  if (responseFormat.type === 'json_object' || responseFormat.type === 'text') {
    return { format: { type: responseFormat.type } };
  }
  if (
    responseFormat.type === 'json_schema' &&
    isRecord(responseFormat.json_schema) &&
    typeof responseFormat.json_schema.name === 'string' &&
    isRecord(responseFormat.json_schema.schema)
  ) {
    const schemaSpec = responseFormat.json_schema;
    return {
      format: {
        type: 'json_schema',
        name: schemaSpec.name,
        schema: schemaSpec.schema,
        ...(typeof schemaSpec.description === 'string'
          ? { description: schemaSpec.description }
          : {}),
        ...(typeof schemaSpec.strict === 'boolean'
          ? { strict: schemaSpec.strict }
          : {}),
      },
    };
  }
  return undefined;
}

function normalizeResponsesExtraBody(
  extraBody: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!extraBody) return {};
  const { response_format: responseFormat, ...rest } = extraBody;
  if (responseFormat === undefined || rest.text !== undefined) {
    return rest;
  }
  const translatedText = translateResponseFormatToResponsesText(responseFormat);
  return translatedText ? { ...rest, text: translatedText } : rest;
}

export async function callOpenAIResponsesTextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const body: Record<string, unknown> = {
    ...normalizeResponsesExtraBody(options.extraBody),
    ...buildResponsesRequestBody({
      provider: context.provider,
      model: context.model,
      messages,
      tools: options.tools,
      maxTokens: context.maxTokens,
      // Each task's instructions are the shared prefix, across sessions.
      promptCacheKey: `hybridclaw-aux-${options.task}`,
    }),
    stream: true,
  };

  const response = await fetch(`${context.baseUrl}/responses`, {
    method: 'POST',
    headers: {
      ...buildAuxiliaryJsonHeaders({
        apiKey: context.apiKey,
        requestHeaders: context.requestHeaders,
      }),
      Accept: 'text/event-stream, application/json',
    },
    body: JSON.stringify(body),
    signal: createAuxiliaryTimeoutSignal(options.timeoutMs),
  });
  if (!response.ok) await throwAuxiliaryResponseError(response);

  const contentType = (
    response.headers.get('content-type') || ''
  ).toLowerCase();
  let completion: ResponsesCompletion;
  if (
    contentType.includes('application/json') &&
    !contentType.includes('event-stream')
  ) {
    completion = adaptResponsesPayload(await response.json(), context.model);
  } else {
    if (!response.body) {
      throw new Error('Auxiliary provider returned no response body.');
    }
    const reader = response.body.getReader();
    const state = createResponsesStreamState(context.model);
    const handlers = { onTextDelta: () => undefined };
    try {
      for await (const event of readServerSentEvents(() => reader.read())) {
        if (
          consumeResponsesStreamEvent(event.data, event.event, state, handlers)
        )
          break;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    completion = buildResponsesStreamResponse(state, context.model);
  }

  return {
    content: extractResponseTextContent(completion.choices[0]?.message.content),
    usage: readAuxiliaryModelUsage(completion.usage),
  };
}
