/**
 * Gateway auxiliary text transport for OpenAI-compatible `/chat/completions`
 * providers (both remote `OPENAI_COMPAT_REMOTE_PROVIDER_IDS` and local
 * `lmstudio`/`llamacpp`/`vllm`/`mlx`), using the shared chat-completions
 * codec. Retries once with `max_completion_tokens` when an upstream rejects
 * `max_tokens`.
 *
 * NOT the OpenAI/Codex Responses transport (`openai.ts`) or the HybridAI
 * transport (`hybridai.ts`).
 */
import { buildChatCompletionsBody } from '@hybridclaw/shared/provider-wire/chat-completions';
import { normalizeOpenAICompatModelName } from '@hybridclaw/shared/provider-wire/model-names';
import { isAnthropicProviderModel } from '@hybridclaw/shared/request-max-tokens';
import { extractResponseTextContent } from '@hybridclaw/shared/response-text';
import { collapseSystemMessages } from '@hybridclaw/shared/system-messages';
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

function shouldRetryWithMaxCompletionTokens(
  responseText: string,
  maxTokens: number | undefined,
): boolean {
  if (!maxTokens) return false;
  const normalized = responseText.toLowerCase();
  return (
    normalized.includes('max_tokens') ||
    normalized.includes('max completion tokens') ||
    normalized.includes('max_completion_tokens')
  );
}

function openAICompatRequestMaxTokens(
  context: AuxiliaryTextCallContext,
): number | undefined {
  if (
    context.provider === 'openrouter' &&
    !isAnthropicProviderModel(context.model)
  ) {
    return undefined;
  }
  return context.maxTokens;
}

export async function callOpenAICompatTextModel(
  context: AuxiliaryTextCallContext,
  messages: ChatMessage[],
  options: AuxiliaryRequestOptions,
): Promise<AuxiliaryTextResponse> {
  const maxTokens = openAICompatRequestMaxTokens(context);
  const body = withAuxiliaryCoreRequestBody(
    buildChatCompletionsBody({
      model: normalizeOpenAICompatModelName(context.provider, context.model),
      messages: collapseSystemMessages(messages),
      tools: options.tools,
      maxTokens,
    }),
    options,
    context.provider,
  );

  let response = await fetch(`${context.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildAuxiliaryJsonHeaders({
      apiKey: context.apiKey,
      requestHeaders: context.requestHeaders,
      includeAuthorization: Boolean(context.apiKey),
    }),
    body: JSON.stringify(body),
    signal: createAuxiliaryTimeoutSignal(options.timeoutMs),
  });

  if (!response.ok) {
    const responseText = await response.text();
    if (shouldRetryWithMaxCompletionTokens(responseText, maxTokens)) {
      delete body.max_tokens;
      body.max_completion_tokens = maxTokens;
      response = await fetch(`${context.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: buildAuxiliaryJsonHeaders({
          apiKey: context.apiKey,
          requestHeaders: context.requestHeaders,
          includeAuthorization: Boolean(context.apiKey),
        }),
        body: JSON.stringify(body),
        signal: createAuxiliaryTimeoutSignal(options.timeoutMs),
      });
      if (!response.ok) await throwAuxiliaryResponseError(response);
    } else {
      throw new Error(
        `Auxiliary provider call failed with ${response.status}: ${responseText}`,
      );
    }
  }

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
