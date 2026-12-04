import type { ChatMessage } from '@hybridclaw/contracts/agent-io';
import {
  buildOllamaChatRequestBody,
  normalizeOllamaBaseUrl,
} from '@hybridclaw/shared/provider-wire/ollama-chat';
import { describe, expect, it } from 'vitest';

describe('normalizeOllamaBaseUrl', () => {
  it.each([
    ['http://127.0.0.1:11434', 'http://127.0.0.1:11434'],
    ['http://127.0.0.1:11434/', 'http://127.0.0.1:11434'],
    ['http://127.0.0.1:11434/v1', 'http://127.0.0.1:11434'],
    ['http://127.0.0.1:11434/V1/', 'http://127.0.0.1:11434'],
    ['  http://ollama.example.com:11434///  ', 'http://ollama.example.com:11434'],
  ])('normalizes %s -> %s', (input, expected) => {
    expect(normalizeOllamaBaseUrl(input)).toBe(expected);
  });
});

describe('buildOllamaChatRequestBody', () => {
  it('strips ollama/ prefix, maps base64 images, tool calls, and tool_name', () => {
    const messages: ChatMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Inspect this image' },
          {
            type: 'image_url',
            image_url: { url: 'data:image/png;base64,QUJDRA==' },
          },
          {
            type: 'image_url',
            image_url: { url: 'https://example.com/ignored.png' },
          },
        ],
      },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'lookup', arguments: '{"q":"hybridclaw"}' },
          },
          {
            id: 'call_2',
            type: 'function',
            function: { name: 'broken', arguments: 'not-json' },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call_1',
        content: 'found',
      },
    ];

    const body = buildOllamaChatRequestBody({
      model: 'ollama/qwen3:8b',
      messages,
      tools: [
        {
          type: 'function',
          function: {
            name: 'lookup',
            description: 'Lookup',
            parameters: { type: 'object', properties: {}, required: [] },
          },
        },
      ],
      stream: false,
      contextWindow: 16_384.9,
      maxTokens: 256.4,
      temperature: 0,
      extraBody: {
        keep_alive: '10m',
        options: { top_p: 0.9 },
        model: 'overridden',
      },
    });

    expect(body).toEqual({
      keep_alive: '10m',
      model: 'qwen3:8b',
      stream: false,
      messages: [
        {
          role: 'user',
          content: 'Inspect this image',
          images: ['QUJDRA=='],
        },
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { function: { name: 'lookup', arguments: { q: 'hybridclaw' } } },
            { function: { name: 'broken', arguments: {} } },
          ],
        },
        {
          role: 'tool',
          tool_name: 'lookup',
          content: 'found',
        },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'lookup',
            description: 'Lookup',
            parameters: { type: 'object', properties: {}, required: [] },
          },
        },
      ],
      options: {
        num_ctx: 16_384,
        top_p: 0.9,
        num_predict: 256,
        temperature: 0,
      },
    });
  });

  it('omits tools and options when unset', () => {
    const body = buildOllamaChatRequestBody({
      model: 'llama3.2',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    });

    expect(body).toEqual({
      model: 'llama3.2',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    });
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('options');
  });
});
