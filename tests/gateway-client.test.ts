import { afterEach, expect, test, vi } from 'vitest';

async function importGatewayClient() {
  vi.resetModules();
  vi.doMock('../src/config/config.js', () => ({
    GATEWAY_API_TOKEN: '',
    GATEWAY_CLIENT_BASE_URL: 'http://gateway.test',
  }));
  return import('../src/gateway/gateway-client.js');
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock('../src/config/config.js');
});

test('gatewayChatStream parses approval events before the final result', async () => {
  const encoder = new TextEncoder();
  const payload = `${JSON.stringify({
    type: 'approval',
    approvalId: 'approve123',
    prompt: 'I need your approval before I control a local app.',
    intent: 'control a local app with `open -a Music`',
    reason: 'this command controls host GUI or application state',
    allowSession: true,
    allowAgent: false,
    expiresAt: 1_710_000_000_000,
  })}\n${JSON.stringify({
    type: 'result',
    result: {
      status: 'success',
      result: 'I need your approval before I control a local app.',
      toolsUsed: ['bash'],
      pluginsUsed: ['qmd-memory'],
      pendingApproval: {
        approvalId: 'approve123',
        prompt: 'I need your approval before I control a local app.',
        intent: 'control a local app with `open -a Music`',
        reason: 'this command controls host GUI or application state',
        allowSession: true,
        allowAgent: false,
        expiresAt: 1_710_000_000_000,
      },
    },
  })}\n`;
  const splitAt = Math.floor(payload.length / 2);
  const chunks = [payload.slice(0, splitAt), payload.slice(splitAt)];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(stream, { status: 200 })),
  );

  const { gatewayChatStream } = await importGatewayClient();
  const events: unknown[] = [];

  const result = await gatewayChatStream(
    {
      sessionId: 's1',
      guildId: null,
      channelId: 'web',
      userId: 'user-1',
      username: 'web',
      content: 'play music',
      stream: true,
    },
    (event) => {
      events.push(event);
    },
  );

  expect(events).toEqual([
    {
      type: 'approval',
      approvalId: 'approve123',
      prompt: 'I need your approval before I control a local app.',
      intent: 'control a local app with `open -a Music`',
      reason: 'this command controls host GUI or application state',
      allowSession: true,
      allowAgent: false,
      expiresAt: 1_710_000_000_000,
    },
  ]);
  expect(result).toMatchObject({
    status: 'success',
    result: 'I need your approval before I control a local app.',
    pluginsUsed: ['qmd-memory'],
  });
});

test('gatewayChatStream parses thinking events separately from text', async () => {
  const payload = `${JSON.stringify({
    type: 'thinking',
    delta: 'checking channels',
  })}\n${JSON.stringify({
    type: 'text',
    delta: 'Visible answer',
  })}\n${JSON.stringify({
    type: 'result',
    result: {
      status: 'success',
      result: 'Visible answer',
      toolsUsed: [],
    },
  })}\n`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(payload, { status: 200 })),
  );

  const { gatewayChatStream } = await importGatewayClient();
  const events: unknown[] = [];

  const result = await gatewayChatStream(
    {
      sessionId: 's1',
      guildId: null,
      channelId: 'web',
      userId: 'user-1',
      username: 'web',
      content: 'hello',
      stream: true,
    },
    (event) => {
      events.push(event);
    },
  );

  expect(events).toEqual([
    { type: 'thinking', delta: 'checking channels' },
    { type: 'text', delta: 'Visible answer' },
  ]);
  expect(result).toMatchObject({
    status: 'success',
    result: 'Visible answer',
  });
});

test('fetchGatewayAdminSkills requests the admin skill catalog', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            extraDirs: [],
            disabled: ['apple-calendar'],
            channelDisabled: {
              discord: ['himalaya'],
            },
            skills: [],
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
            },
          },
        ),
    ),
  );

  const { fetchGatewayAdminSkills } = await importGatewayClient();
  const result = await fetchGatewayAdminSkills();

  expect(result).toEqual({
    extraDirs: [],
    disabled: ['apple-calendar'],
    channelDisabled: {
      discord: ['himalaya'],
    },
    skills: [],
  });
  expect(fetch).toHaveBeenCalledWith(
    'http://gateway.test/api/admin/skills',
    expect.objectContaining({
      method: 'GET',
    }),
  );
});

test('saveGatewayAdminSkillEnabled writes optional channel scope to the admin endpoint', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            extraDirs: [],
            disabled: [],
            channelDisabled: {
              discord: ['apple-calendar'],
            },
            skills: [],
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
            },
          },
        ),
    ),
  );

  const { saveGatewayAdminSkillEnabled } = await importGatewayClient();
  await saveGatewayAdminSkillEnabled({
    name: 'apple-calendar',
    enabled: false,
    channel: 'discord',
  });

  expect(fetch).toHaveBeenCalledWith(
    'http://gateway.test/api/admin/skills',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({
        name: 'apple-calendar',
        enabled: false,
        channel: 'discord',
      }),
    }),
  );
});

test('gatewayCommand surfaces structured command error text instead of only HTTP status', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            kind: 'error',
            title: 'Error',
            text: 'HybridAI rejected the configured API key: Invalid API key provided.',
          }),
          {
            status: 400,
            headers: {
              'Content-Type': 'application/json',
            },
          },
        ),
    ),
  );

  const { gatewayCommand } = await importGatewayClient();

  await expect(
    gatewayCommand({
      sessionId: 's1',
      guildId: null,
      channelId: 'web',
      args: ['bot', 'list'],
    }),
  ).rejects.toThrow(
    'Gateway error: HybridAI rejected the configured API key: Invalid API key provided.',
  );
});

test('gatewayCommand prefers payload.error when payload.text is empty', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            kind: 'error',
            title: 'Error',
            text: '   ',
            error: 'Meaningful fallback error',
          }),
          {
            status: 400,
            headers: {
              'Content-Type': 'application/json',
            },
          },
        ),
    ),
  );

  const { gatewayCommand } = await importGatewayClient();

  await expect(
    gatewayCommand({
      sessionId: 's1',
      guildId: null,
      channelId: 'web',
      args: ['bot', 'list'],
    }),
  ).rejects.toThrow('Gateway error: Meaningful fallback error');
});

test('gatewayUploadMedia posts raw bytes with filename and content-type headers', async () => {
  const fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          media: {
            path: '/uploaded-media-cache/2026-03-24/upload.png',
            url: '/api/artifact?path=%2Fuploaded-media-cache%2F2026-03-24%2Fupload.png',
            originalUrl:
              '/api/artifact?path=%2Fuploaded-media-cache%2F2026-03-24%2Fupload.png',
            mimeType: 'image/png',
            sizeBytes: 4,
            filename: 'upload.png',
          },
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      ),
  );
  vi.stubGlobal('fetch', fetchMock);

  const { gatewayUploadMedia } = await importGatewayClient();
  const body = Buffer.from('test');
  const result = await gatewayUploadMedia({
    filename: 'upload.png',
    body,
    mimeType: 'image/png',
  });

  expect(result.media.filename).toBe('upload.png');
  expect(fetchMock).toHaveBeenCalledWith(
    'http://gateway.test/api/media/upload',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({
        'Content-Type': 'image/png',
        'X-Hybridclaw-Filename': 'upload.png',
      }),
    }),
  );
  const [, requestInit] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(Array.from(requestInit.body as Uint8Array)).toEqual(Array.from(body));
});

test('proactive acknowledgement sends the claim and rendered IDs', async () => {
  const fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ acknowledged: 1 }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const { gatewayAcknowledgeProactive } = await importGatewayClient();
  await gatewayAcknowledgeProactive('tui', 'test-claim', [12]);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe('http://gateway.test/api/proactive/pull');
  expect(init.method).toBe('POST');
  expect(JSON.parse(init.body as string)).toEqual({
    channelId: 'tui',
    claimToken: 'test-claim',
    ids: [12],
  });
});
