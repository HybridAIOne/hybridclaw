/**
 * Ollama transport preserves visible answers, tool calls, and finish reasons.
 * Reasoning is streamed separately and never becomes a completion claim;
 * the agent loop decides how to handle an empty or truncated answer.
 */
import { resolveModelBehavior } from '@hybridclaw/shared/model-behavior';
import {
  buildOllamaChatRequestBody,
  normalizeOllamaBaseUrl,
} from '@hybridclaw/shared/provider-wire/ollama-chat';
import {
  finalizeParsedToolCalls,
  INCOMPLETE_RESPONSE,
} from '../model-response-completion.js';
import type { ChatCompletionResponse, ToolCall } from '../types.js';
import {
  emitRawNdjsonLineDebug,
  logLastPrompt,
  logModelResponseDebug,
  type NormalizedCallArgs,
  type NormalizedStreamCallArgs,
  ProviderRequestError,
  readRetryAfterMs,
} from './shared.js';
import { emitResponseTextDeltas } from './stream-utils.js';
import {
  createThinkingStreamEmitter,
  extractThinkingBlocks,
} from './thinking-extractor.js';
import {
  normalizeToolCalls,
  resolveToolCallTextParser,
} from './tool-call-normalizer.js';

interface OllamaStreamPayload {
  model?: string;
  done?: boolean;
  done_reason?: string;
  message?: {
    role?: string;
    content?: string;
    thinking?: string;
    tool_calls?: unknown[];
  };
  prompt_eval_count?: number;
  eval_count?: number;
}

function buildRequestBody(
  args: NormalizedCallArgs,
  stream: boolean,
): Record<string, unknown> {
  return buildOllamaChatRequestBody({
    model: args.model,
    messages: args.messages,
    tools: args.tools,
    stream,
    maxTokens: args.maxTokens,
    contextWindow: args.contextWindow,
  });
}

function buildUsage(
  payload: OllamaStreamPayload,
): ChatCompletionResponse['usage'] | undefined {
  const promptTokens =
    typeof payload.prompt_eval_count === 'number'
      ? payload.prompt_eval_count
      : 0;
  const completionTokens =
    typeof payload.eval_count === 'number' ? payload.eval_count : 0;
  if (promptTokens === 0 && completionTokens === 0) return undefined;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };
}

function finalizeToolCalls(
  rawToolCalls: unknown[] | undefined,
  content: string | null,
  model: string | undefined,
  modelBehavior: NormalizedCallArgs['modelBehavior'],
): { content: string | null; toolCalls: ToolCall[] } {
  const behavior = resolveModelBehavior({
    model,
    configured: modelBehavior,
  });
  const parser =
    behavior?.thinkingFormat === 'qwen'
      ? 'qwen'
      : resolveToolCallTextParser(model);
  return normalizeToolCalls(rawToolCalls as ToolCall[] | undefined, content, {
    parser,
    recoverBlankStructuredNameFromContent: parser === 'mistral',
  });
}

function adaptOllamaPayload(
  payload: OllamaStreamPayload,
  rawContent: string,
  rawToolCalls: unknown[] | undefined,
  modelBehavior: NormalizedCallArgs['modelBehavior'],
): ChatCompletionResponse {
  const content = extractThinkingBlocks(rawContent).content;
  const normalized = finalizeParsedToolCalls(
    finalizeToolCalls(rawToolCalls, content, payload.model, modelBehavior),
    payload.done === false ? INCOMPLETE_RESPONSE : payload.done_reason,
  );
  const usage = buildUsage(payload);
  return {
    id: 'ollama',
    model: payload.model || '',
    choices: [
      {
        message: {
          role: payload.message?.role || 'assistant',
          content: normalized.content,
          ...(normalized.toolCalls.length > 0
            ? { tool_calls: normalized.toolCalls }
            : {}),
        },
        finish_reason: normalized.finishReason,
      },
    ],
    ...(usage ? { usage } : {}),
  };
}

export async function callOllamaProvider(
  args: NormalizedCallArgs,
): Promise<ChatCompletionResponse> {
  const body = buildRequestBody(args, false);
  const endpointUrl = `${normalizeOllamaBaseUrl(args.baseUrl)}/api/chat`;
  if (args.debugModelResponses) {
    logLastPrompt({
      sessionId: args.sessionId,
      provider: args.provider,
      model: args.model,
      kind: 'ollama_non_streaming_request',
      request: {
        method: 'POST',
        url: endpointUrl,
        body,
      },
    });
  }
  const response = await fetch(endpointUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(args.requestHeaders || {}),
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new ProviderRequestError(
      response.status,
      await response.text(),
      readRetryAfterMs(response.headers),
    );
  }

  const payload = (await response.json()) as OllamaStreamPayload;
  if (args.debugModelResponses) {
    logModelResponseDebug({
      provider: args.provider,
      model: args.model,
      kind: 'raw_non_streaming_response',
      response: payload,
    });
  }
  return adaptOllamaPayload(
    payload,
    payload.message?.content || '',
    payload.message?.tool_calls,
    args.modelBehavior,
  );
}

export async function callOllamaProviderStream(
  args: NormalizedStreamCallArgs,
): Promise<ChatCompletionResponse> {
  const body = buildRequestBody(args, true);
  const endpointUrl = `${normalizeOllamaBaseUrl(args.baseUrl)}/api/chat`;
  if (args.debugModelResponses) {
    logLastPrompt({
      sessionId: args.sessionId,
      provider: args.provider,
      model: args.model,
      kind: 'ollama_streaming_request',
      request: {
        method: 'POST',
        url: endpointUrl,
        body,
      },
    });
  }
  const response = await fetch(endpointUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson, application/json',
      ...(args.requestHeaders || {}),
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new ProviderRequestError(
      response.status,
      await response.text(),
      readRetryAfterMs(response.headers),
    );
  }

  const contentType = (
    response.headers.get('content-type') || ''
  ).toLowerCase();
  if (contentType.includes('application/json') || !response.body) {
    const adapted = await callOllamaProvider(args);
    emitResponseTextDeltas(adapted, args.onTextDelta);
    return adapted;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const streamEmitter = createThinkingStreamEmitter(args.onTextDelta, {
    onThinkingDelta: args.onThinkingDelta,
  });

  let buffer = '';
  let sawPayload = false;
  let rawContent = '';
  let latestPayload: OllamaStreamPayload = {};
  let rawToolCalls: unknown[] | undefined;
  let streamDone = false;

  try {
    while (!streamDone) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        emitRawNdjsonLineDebug(args, line);
        const trimmed = line.trim();
        if (!trimmed) continue;
        let payload: OllamaStreamPayload;
        try {
          payload = JSON.parse(trimmed) as OllamaStreamPayload;
        } catch {
          continue;
        }

        args.onActivity?.();
        sawPayload = true;
        latestPayload = payload;
        if (
          typeof payload.message?.content === 'string' &&
          payload.message.content
        ) {
          rawContent += payload.message.content;
          if (/[<]\/?think[>]/i.test(payload.message.content)) {
            streamEmitter.pushRaw(payload.message.content);
          } else {
            streamEmitter.pushVisible(payload.message.content);
          }
        }
        if (
          typeof payload.message?.thinking === 'string' &&
          payload.message.thinking
        ) {
          streamEmitter.pushThinking(payload.message.thinking);
        }
        if (
          Array.isArray(payload.message?.tool_calls) &&
          payload.message.tool_calls.length > 0
        ) {
          rawToolCalls = payload.message.tool_calls;
        }
        if (payload.done) {
          streamDone = true;
          break;
        }
      }
    }

    if (!streamDone && buffer.trim()) {
      emitRawNdjsonLineDebug(args, buffer);
      try {
        const payload = JSON.parse(buffer.trim()) as OllamaStreamPayload;
        args.onActivity?.();
        sawPayload = true;
        latestPayload = payload;
        if (
          typeof payload.message?.content === 'string' &&
          payload.message.content
        ) {
          rawContent += payload.message.content;
          if (/[<]\/?think[>]/i.test(payload.message.content)) {
            streamEmitter.pushRaw(payload.message.content);
          } else {
            streamEmitter.pushVisible(payload.message.content);
          }
        }
        if (
          typeof payload.message?.thinking === 'string' &&
          payload.message.thinking
        ) {
          streamEmitter.pushThinking(payload.message.thinking);
        }
        if (
          Array.isArray(payload.message?.tool_calls) &&
          payload.message.tool_calls.length > 0
        ) {
          rawToolCalls = payload.message.tool_calls;
        }
      } catch {
        // Ignore trailing parse failure.
      }
    }
  } finally {
    reader.releaseLock();
    decoder.decode();
  }

  if (!sawPayload) throw new Error('Streaming response ended without payload');
  if (!latestPayload.done) latestPayload = { ...latestPayload, done: false };

  streamEmitter.close();

  return adaptOllamaPayload(
    latestPayload,
    rawContent,
    rawToolCalls,
    args.modelBehavior,
  );
}
