import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  callOpenAICodexProvider,
  callOpenAICodexProviderStream,
} from '../container/src/providers/openai-codex.js';
import type { ChatMessage, ToolDefinition } from '../container/src/types.js';

function makeEventStreamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

const messages: ChatMessage[] = [{ role: 'user', content: 'hello' }];
const tools: ToolDefinition[] = [];

const baseArgs = {
  provider: 'openai-codex' as const,
  baseUrl: 'https://chatgpt.com/backend-api/codex',
  apiKey: 'codex-key',
  model: 'openai-codex/gpt-5.4',
  chatbotId: '',
  enableRag: false,
  requestHeaders: { 'OpenAI-Beta': 'responses=experimental' },
  messages,
  tools,
  maxTokens: 128,
  isLocal: false,
  contextWindow: 200_000,
  thinkingFormat: undefined,
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('OpenAI Codex provider', () => {
  test('uses top-level output_text when output is empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as Record<
          string,
          unknown
        >;
        expect(body.tools).toBeUndefined();
        expect(body.tool_choice).toBeUndefined();
        expect(body.parallel_tool_calls).toBeUndefined();
        return new Response(
          JSON.stringify({
            id: 'resp_1',
            model: 'gpt-5.4',
            output: [],
            output_text: 'Created llm-wiki',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }),
    );

    const result = await callOpenAICodexProvider(baseArgs);

    expect(result.choices[0]?.message.content).toBe('Created llm-wiki');
  });

  test('sends a stable prompt_cache_key derived from the session id', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<
        string,
        unknown
      >;
      expect(body.prompt_cache_key).toBe('sess_abc123');
      return new Response(
        JSON.stringify({
          id: 'resp_5',
          model: 'gpt-5.4',
          output: [],
          output_text: 'ok',
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    await callOpenAICodexProvider({ ...baseArgs, sessionId: 'sess_abc123' });

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  test('prefers explicit promptCacheKey over sessionId when both are set', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<
        string,
        unknown
      >;
      expect(body.prompt_cache_key).toBe('hybridclaw-0123456789abcdef');
      return new Response(
        JSON.stringify({
          id: 'resp_5b',
          model: 'gpt-5.4',
          output: [],
          output_text: 'ok',
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    await callOpenAICodexProvider({
      ...baseArgs,
      sessionId: 'random-per-request-session',
      promptCacheKey: 'hybridclaw-0123456789abcdef',
    });

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  test('omits prompt_cache_key when no session id is set', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<
        string,
        unknown
      >;
      expect(body.prompt_cache_key).toBeUndefined();
      return new Response(
        JSON.stringify({
          id: 'resp_6',
          model: 'gpt-5.4',
          output: [],
          output_text: 'ok',
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    await callOpenAICodexProvider(baseArgs);

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  test('backfills empty completed stream payloads from streamed text deltas', async () => {
    const deltas: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeEventStreamResponse([
          'event: response.output_text.delta\r\n',
          'data: {"type":"response.output_text.delta","delta":"mkdir "}\r\n\r\n',
          'event: response.output_text.delta\r\n',
          'data: {"type":"response.output_text.delta","delta":"llm-wiki"}\r\n\r\n',
          'event: response.completed\r\n',
          'data: {"type":"response.completed","response":{"id":"resp_2","model":"gpt-5.4","output":[]}}\r\n\r\n',
        ]),
      ),
    );

    const result = await callOpenAICodexProviderStream({
      ...baseArgs,
      onTextDelta: (delta) => deltas.push(delta),
    });

    expect(deltas).toEqual(['mkdir ', 'llm-wiki']);
    expect(result.choices[0]?.message.content).toBe('mkdir llm-wiki');
  });

  test('treats response.incomplete as terminal when streamed output is recoverable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeEventStreamResponse([
          'event: response.output_text.delta\r\n',
          'data: {"type":"response.output_text.delta","delta":"ls -la"}\r\n\r\n',
          'event: response.incomplete\r\n',
          'data: {"type":"response.incomplete","response":{"id":"resp_3","model":"gpt-5.4","status":"incomplete","output":[]}}\r\n\r\n',
        ]),
      ),
    );

    const result = await callOpenAICodexProviderStream({
      ...baseArgs,
      onTextDelta: () => undefined,
    });

    expect(result.choices[0]?.message.content).toBe('ls -la');
    expect(result.choices[0]?.finish_reason).toBe('length');
  });

  test('surfaces the error a response.failed event carries on its response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeEventStreamResponse([
          'event: response.failed\r\n',
          'data: {"type":"response.failed","response":{"id":"resp_5","status":"failed","error":{"code":"context_length_exceeded","message":"Your input exceeds the context window of this model."}}}\r\n\r\n',
        ]),
      ),
    );

    await expect(
      callOpenAICodexProviderStream({
        ...baseArgs,
        onTextDelta: () => undefined,
      }),
    ).rejects.toThrow('Your input exceeds the context window of this model.');
  });

  test('times out a stalled streaming response after the first event', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'event: response.created\r\n' +
                    'data: {"type":"response.created","response":{"id":"resp_4","model":"gpt-5.4"}}\r\n\r\n',
                ),
              );
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          },
        );
      }),
    );

    const resultPromise = callOpenAICodexProviderStream({
      ...baseArgs,
      onTextDelta: () => undefined,
    });
    const assertion = expect(resultPromise).rejects.toThrow(
      'Stream idle timeout after 90000ms',
    );

    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(90_000);

    await assertion;
  });

  test('fails explicitly when Codex returns no output at all', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              id: 'resp_4',
              model: 'gpt-5.4',
              output: [],
            }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            },
          ),
      ),
    );

    await expect(callOpenAICodexProvider(baseArgs)).rejects.toThrow(
      'Codex Responses API returned no output items',
    );
  });
});
