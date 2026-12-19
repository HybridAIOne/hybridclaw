import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  detectToolCallLoop,
  recordToolCallOutcome,
} from '../container/src/tool-loop-detection.js';

describe.sequential('container tool runtime guards', () => {
  let workspaceRoot = '';
  let tempImagePath = '';

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
    if (workspaceRoot) {
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
      workspaceRoot = '';
    }
    if (tempImagePath) {
      fs.rmSync(tempImagePath, { force: true });
      tempImagePath = '';
    }
  });

  test('keeps read output with error-like words as a successful tool result', async () => {
    workspaceRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-tool-guards-'),
    );
    fs.writeFileSync(
      path.join(workspaceRoot, 'notes.md'),
      'Formula Error Prevention\ninvalid references are bad examples.\n',
    );
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspaceRoot);

    const { executeToolWithMetadata } = await import(
      '../container/src/tools.js'
    );
    const result = await executeToolWithMetadata(
      'read',
      JSON.stringify({ path: 'notes.md' }),
    );

    expect(result.isError).toBe(false);
    expect(result.output).toContain('Formula Error Prevention');
  });

  test('marks explicit tool failures structurally', async () => {
    workspaceRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-tool-guards-'),
    );
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspaceRoot);

    const { executeToolWithMetadata } = await import(
      '../container/src/tools.js'
    );
    const result = await executeToolWithMetadata(
      'read',
      JSON.stringify({ path: 'missing.md' }),
    );

    expect(result.isError).toBe(true);
    expect(result.output).toContain('File not found');
  });

  test('vision_analyze supports vllm without apiKey or chatbotId', async () => {
    tempImagePath = path.join(
      os.tmpdir(),
      `hybridclaw-vision-${Date.now()}.jpg`,
    );
    fs.writeFileSync(tempImagePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'Detected test image.',
                },
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { executeToolWithMetadata, setMediaContext } = await import(
      '../container/src/tools.js'
    );
    setMediaContext([], [], true);
    const { setModelContext } = await import(
      '../container/src/model-context.js'
    );
    setModelContext({
      provider: 'vllm',
      providerMethod: undefined,
      baseUrl: 'http://haigpu1:8000/v1',
      apiKey: '',
      model: 'vllm/Qwen/Qwen3.5-27B-FP8',
      chatbotId: '',
    });

    const result = await executeToolWithMetadata(
      'vision_analyze',
      JSON.stringify({
        image_url: tempImagePath,
        question: 'What is in this image?',
      }),
    );

    expect(result.isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://haigpu1:8000/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.not.objectContaining({
          Authorization: expect.any(String),
        }),
      }),
    );
    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(requestBody).toMatchObject({
      model: 'Qwen/Qwen3.5-27B-FP8',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is in this image?' },
            {
              type: 'image_url',
              image_url: expect.objectContaining({
                url: expect.stringMatching(/^data:image\/jpeg;base64,/),
              }),
            },
          ],
        },
      ],
    });
    expect(result.output).toContain('"success": true');
    expect(result.output).toContain('Detected test image.');
  });

  test('vision_analyze resolves /api/artifact?path=... URLs to their local image path', async () => {
    tempImagePath = path.join(
      os.tmpdir(),
      `hybridclaw-vision-artifact-${Date.now()}.jpg`,
    );
    fs.writeFileSync(tempImagePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'Detected test image.',
                },
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { executeToolWithMetadata, setMediaContext } = await import(
      '../container/src/tools.js'
    );
    setMediaContext([], [], true);
    const { setModelContext } = await import(
      '../container/src/model-context.js'
    );
    setModelContext({
      provider: 'vllm',
      providerMethod: undefined,
      baseUrl: 'http://haigpu1:8000/v1',
      apiKey: '',
      model: 'vllm/Qwen/Qwen3.5-27B-FP8',
      chatbotId: '',
    });

    const result = await executeToolWithMetadata(
      'vision_analyze',
      JSON.stringify({
        image_url: `/api/artifact?path=${encodeURIComponent(tempImagePath)}`,
        question: 'What is in this image?',
      }),
    );

    expect(result.isError).toBe(false);
    expect(result.output).toContain('"success": true');
    expect(result.output).toContain('Detected test image.');
  });

  test('vision_analyze infers vllm provider from prefixed model context', async () => {
    tempImagePath = path.join(
      os.tmpdir(),
      `hybridclaw-vision-${Date.now()}.jpg`,
    );
    fs.writeFileSync(tempImagePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'Detected test image.',
                },
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { executeToolWithMetadata, setMediaContext } = await import(
      '../container/src/tools.js'
    );
    setMediaContext([], [], true);
    const { setModelContext } = await import(
      '../container/src/model-context.js'
    );
    setModelContext({
      provider: undefined,
      providerMethod: undefined,
      baseUrl: 'http://haigpu1:8000/v1',
      apiKey: '',
      model: 'vllm/Qwen/Qwen3.5-27B-FP8',
      chatbotId: '',
    });

    const result = await executeToolWithMetadata(
      'vision_analyze',
      JSON.stringify({
        image_url: tempImagePath,
        question: 'What is in this image?',
      }),
    );

    expect(result.isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://haigpu1:8000/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.not.objectContaining({
          Authorization: expect.any(String),
        }),
      }),
    );
    expect(result.output).toContain('"success": true');
    expect(result.output).toContain('Detected test image.');
  });

  test('vision_analyze uses streaming for openai-codex fallback vision requests', async () => {
    tempImagePath = path.join(
      os.tmpdir(),
      `hybridclaw-vision-${Date.now()}.png`,
    );
    fs.writeFileSync(tempImagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(input).toBe('https://chatgpt.com/backend-api/codex/responses');
        const body = JSON.parse(String(init?.body || '{}')) as Record<
          string,
          unknown
        >;
        expect(body).toMatchObject({
          model: 'gpt-5.4',
          stream: true,
        });
        return new Response(
          JSON.stringify({
            id: 'resp_codex',
            model: 'gpt-5.4',
            output: [
              {
                type: 'message',
                role: 'assistant',
                content: [
                  { type: 'output_text', text: 'Detected via Codex stream.' },
                ],
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const { executeToolWithMetadata, setMediaContext } = await import(
      '../container/src/tools.js'
    );
    setMediaContext([], [], true);
    const { setModelContext, setTaskModelPolicies } = await import(
      '../container/src/model-context.js'
    );
    setModelContext({
      provider: 'openai-codex',
      providerMethod: undefined,
      baseUrl: 'https://chatgpt.com/backend-api/codex',
      apiKey: 'codex-test-key',
      model: 'openai-codex/gpt-5.4',
      chatbotId: '',
      requestHeaders: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer codex-test-key',
        'OpenAI-Beta': 'responses=experimental',
      },
    });
    setTaskModelPolicies(undefined);

    const result = await executeToolWithMetadata(
      'vision_analyze',
      JSON.stringify({
        image_url: tempImagePath,
        question: 'What is in this image?',
      }),
    );

    expect(result.isError).toBe(false);
    expect(result.output).toContain('Detected via Codex stream.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('vision_analyze uses Ollama native vision requests', async () => {
    tempImagePath = path.join(
      os.tmpdir(),
      `hybridclaw-vision-${Date.now()}.png`,
    );
    fs.writeFileSync(tempImagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            message: {
              content: 'Detected test image via Ollama.',
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { executeToolWithMetadata, setMediaContext } = await import(
      '../container/src/tools.js'
    );
    setMediaContext([], [], true);
    const { setModelContext } = await import(
      '../container/src/model-context.js'
    );
    setModelContext({
      provider: 'ollama',
      providerMethod: undefined,
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      model: 'ollama/llava:7b',
      chatbotId: '',
    });

    const result = await executeToolWithMetadata(
      'vision_analyze',
      JSON.stringify({
        image_url: tempImagePath,
        question: 'What is in this image?',
      }),
    );

    expect(result.isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:11434/api/chat',
      expect.objectContaining({
        method: 'POST',
      }),
    );
    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(requestBody).toMatchObject({
      model: 'llava:7b',
      stream: false,
      messages: [
        {
          role: 'user',
          content: 'What is in this image?',
          images: [expect.any(String)],
        },
      ],
    });
    expect(requestBody.messages[0].images[0]).not.toMatch(/^data:/);
    expect(result.output).toContain('Detected test image via Ollama.');
  });

  test('vision_analyze adds /v1 for lmstudio base URLs without a version suffix', async () => {
    tempImagePath = path.join(
      os.tmpdir(),
      `hybridclaw-vision-${Date.now()}.jpg`,
    );
    fs.writeFileSync(tempImagePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'Detected test image via LM Studio.',
                },
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { executeToolWithMetadata, setMediaContext } = await import(
      '../container/src/tools.js'
    );
    setMediaContext([], [], true);
    const { setModelContext } = await import(
      '../container/src/model-context.js'
    );
    setModelContext({
      provider: 'lmstudio',
      providerMethod: undefined,
      baseUrl: 'http://127.0.0.1:1234',
      apiKey: '',
      model: 'lmstudio/qwen/qwen2.5-vl',
      chatbotId: '',
    });

    const result = await executeToolWithMetadata(
      'vision_analyze',
      JSON.stringify({
        image_url: tempImagePath,
        question: 'What is in this image?',
      }),
    );

    expect(result.isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:1234/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
      }),
    );
    expect(result.output).toContain('Detected test image via LM Studio.');
  });

  test('vision_analyze prefers the configured vision task model policy', async () => {
    tempImagePath = path.join(
      os.tmpdir(),
      `hybridclaw-vision-${Date.now()}.jpg`,
    );
    fs.writeFileSync(tempImagePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'Detected via task model policy.',
                },
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { executeToolWithMetadata, setMediaContext } = await import(
      '../container/src/tools.js'
    );
    setMediaContext([], [], true);
    const { setModelContext, setTaskModelPolicies } = await import(
      '../container/src/model-context.js'
    );
    setModelContext({
      provider: 'hybridai',
      providerMethod: undefined,
      baseUrl: 'https://hybridai.one',
      apiKey: 'main-model-key',
      model: 'gpt-5-nano',
      chatbotId: 'bot_123',
    });
    setTaskModelPolicies({
      vision: {
        provider: 'lmstudio',
        baseUrl: 'http://127.0.0.1:1234',
        apiKey: '',
        model: 'lmstudio/qwen/qwen2.5-vl',
        chatbotId: '',
        requestHeaders: {},
        isLocal: true,
        maxTokens: 321,
      },
    });

    const result = await executeToolWithMetadata(
      'vision_analyze',
      JSON.stringify({
        image_url: tempImagePath,
        question: 'What is in this image?',
      }),
    );

    expect(result.isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:1234/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
      }),
    );
    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(requestBody).toMatchObject({
      model: 'qwen/qwen2.5-vl',
    });
    expect(requestBody.max_tokens).toBe(321);
    expect(result.output).toContain('Detected via task model policy.');
  });

  test('vision_analyze uses streaming for direct HybridAI vision requests', async () => {
    tempImagePath = path.join(
      os.tmpdir(),
      `hybridclaw-vision-${Date.now()}.png`,
    );
    fs.writeFileSync(tempImagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as Record<
          string,
          unknown
        >;
        expect(body).toMatchObject({
          model: 'gpt-5.4',
          chatbot_id: 'bot_123',
          stream: true,
          stream_options: { include_usage: true },
        });
        return new Response(
          [
            'data: {"id":"resp_vision","model":"gpt-5.4","choices":[{"delta":{"role":"assistant","content":"Detected via HybridAI stream."}}]}',
            'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}',
            'data: [DONE]',
          ].join('\n\n'),
          {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          },
        );
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const { executeToolWithMetadata, setMediaContext } = await import(
      '../container/src/tools.js'
    );
    setMediaContext([], [], true);
    const { setModelContext } = await import(
      '../container/src/model-context.js'
    );
    setModelContext({
      provider: 'hybridai',
      providerMethod: undefined,
      baseUrl: 'https://hybridai.one',
      apiKey: 'hybridai-test-key',
      model: 'gpt-5.4',
      chatbotId: 'bot_123',
    });

    const result = await executeToolWithMetadata(
      'vision_analyze',
      JSON.stringify({
        image_url: tempImagePath,
        question: 'What is in this image?',
      }),
    );

    expect(result.isError).toBe(false);
    expect(result.output).toContain('Detected via HybridAI stream.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('blocks repeated identical discovery calls with identical outcomes', () => {
    const history = [];
    const argsJson = JSON.stringify({ path: 'same.md' });

    for (let i = 0; i < 3; i += 1) {
      recordToolCallOutcome(history, {
        name: 'read',
        arguments: argsJson,
        result: 'same output',
      });
    }

    const result = detectToolCallLoop(history, 'read', argsJson);

    expect(result.stuck).toBe(true);
    if (!result.stuck) return;
    expect(result.detector).toBe('generic_repeat');
    expect(result.count).toBe(4);
  });

  test('blocks repeated ping-pong discovery loops with no new information', () => {
    const history = [];
    const readArgs = JSON.stringify({ path: 'a.md' });
    const globArgs = JSON.stringify({ pattern: '*.md' });

    const read = { name: 'read', arguments: readArgs, result: 'same read' };
    const glob = { name: 'glob', arguments: globArgs, result: 'same glob' };
    recordToolCallOutcome(history, read);
    recordToolCallOutcome(history, glob);
    recordToolCallOutcome(history, read);
    recordToolCallOutcome(history, glob);
    recordToolCallOutcome(history, read);

    const result = detectToolCallLoop(history, 'glob', globArgs);

    expect(result.stuck).toBe(true);
    if (!result.stuck) return;
    expect(result.detector).toBe('ping_pong');
    expect(result.count).toBe(6);
  });

  test('does not block repeated identical bash calls', () => {
    const history = [];
    const argsJson = JSON.stringify({ command: 'python script.py' });

    for (let i = 0; i < 6; i += 1) {
      recordToolCallOutcome(history, {
        name: 'bash',
        arguments: argsJson,
        result: 'same output',
      });
    }

    const result = detectToolCallLoop(history, 'bash', argsJson);

    expect(result.stuck).toBe(false);
  });
});
