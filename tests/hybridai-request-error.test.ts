import { describe, expect, test } from 'vitest';
import {
  isHybridAIEmptyVisibleCompletion,
  ProviderRequestError,
  parseProviderErrorBody,
  summarizeHybridAICompletionForDebug,
} from '../container/src/providers/shared.js';

describe('ProviderRequestError', () => {
  test('rewrites premium-model permission errors into an actionable message', () => {
    const error = new ProviderRequestError(
      403,
      JSON.stringify({
        error: {
          message:
            'Premium models require a paid plan or token-credit balance.',
          type: 'permission_error',
          code: 403,
        },
      }),
    );

    expect(error.message).toBe(
      'Provider API error 403: Premium model access requires a paid plan or token-credit balance. The non-premium HybridAI model is `gpt-6-luna`; use `/model set gpt-6-luna`, add credits, or switch to a configured `huggingface/...`, `openrouter/...`, or `openai-codex/...` model.',
    );
  });

  test('formats nested JSON error bodies with only the extracted message', () => {
    const error = new ProviderRequestError(
      500,
      JSON.stringify({
        error: {
          code: 500,
          message: 'An error occurred while processing your request',
          type: 'server_error',
        },
      }),
    );

    expect(error.message).toBe(
      'Provider API error 500: An error occurred while processing your request',
    );
  });

  test('surfaces top-level detail fields from provider error bodies', () => {
    const error = new ProviderRequestError(
      400,
      JSON.stringify({
        detail: 'Stream must be set to true',
      }),
    );

    expect(error.message).toBe(
      'Provider API error 400: Stream must be set to true',
    );
  });

  test('preserves the original response body for debugging', () => {
    const body = JSON.stringify({
      error: {
        code: 500,
        message: 'An error occurred while processing your request',
        type: 'server_error',
      },
    });
    const error = new ProviderRequestError(500, body);

    expect(error.body).toBe(body);
  });
});

describe('HybridAI empty completion guard', () => {
  test('detects a success payload with no visible text and no tool calls', () => {
    expect(
      isHybridAIEmptyVisibleCompletion({
        id: 'resp_empty',
        model: 'gpt-5-nano',
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 4096,
          total_tokens: 4106,
        },
      }),
    ).toBe(true);
  });

  test('detects whitespace-only content as an empty visible completion', () => {
    expect(
      isHybridAIEmptyVisibleCompletion({
        id: 'resp_blank',
        model: 'gpt-5-nano',
        choices: [
          {
            message: {
              role: 'assistant',
              content: '   \n\t',
            },
            finish_reason: 'stop',
          },
        ],
      }),
    ).toBe(true);
  });

  test('does not flag visible text or tool calls as empty completions', () => {
    expect(
      isHybridAIEmptyVisibleCompletion({
        id: 'resp_text',
        model: 'gpt-5-nano',
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'Done.',
            },
            finish_reason: 'stop',
          },
        ],
      }),
    ).toBe(false);
    expect(
      isHybridAIEmptyVisibleCompletion({
        id: 'resp_tool',
        model: 'gpt-5-nano',
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'bash',
                    arguments: '{"command":"pwd"}',
                  },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      }),
    ).toBe(false);
  });

  test('summarizes the empty completion shape for debug logging', () => {
    expect(
      summarizeHybridAICompletionForDebug({
        id: 'resp_empty',
        model: 'gpt-5-nano',
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 4096,
          total_tokens: 4106,
        },
      }),
    ).toBe('id=resp_empty model=gpt-5-nano finish=stop contentType=null');
  });
});

describe('parseProviderErrorBody', () => {
  test.each([
    [
      'skips blank fields',
      { message: '  ', detail: 'from detail', type: ' ' },
      { message: 'from detail', type: null },
    ],
    [
      'reads a nested error record',
      { error: { message: ' nested ', type: 'server_error' } },
      { message: 'nested', type: 'server_error' },
    ],
    [
      'returns null for a blank JSON string',
      '  ',
      { message: null, type: null },
    ],
    [
      'ignores non-string fields',
      { message: 42, type: {} },
      { message: null, type: null },
    ],
  ])('%s', (_label, body, expected) => {
    expect(parseProviderErrorBody(JSON.stringify(body))).toEqual(expected);
  });

  test('falls back to the raw body when it is not JSON', () => {
    expect(parseProviderErrorBody('  upstream timeout ')).toEqual({
      message: 'upstream timeout',
      type: null,
    });
  });
});
