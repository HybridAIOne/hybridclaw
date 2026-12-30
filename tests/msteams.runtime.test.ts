import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

import { afterEach, describe, expect, test, vi } from 'vitest';

const observeUserMock = vi.fn();
const findUserEmailMock = vi.fn((_userId: string): string | null => null);
const getMemberMock = vi.fn(async (..._args: unknown[]) => ({
  email: 'user@example.com',
}));
const resolveUserAgentMock = vi.fn(() => 'main');
const ensurePersonalAgentMock = vi.fn(() => null);
const channelPolicyMock = vi.fn(() => ({
  allowed: true,
  replyStyle: 'thread',
  requireMention: false,
  tools: [],
}));
const buildSessionIdMock = vi.fn(
  (_activity?: unknown, _agentId?: string) => 'teams:dm:user',
);
const processMock = vi.fn();
const authorizeRequestMock = vi.fn(async (_req, _res, next) => next());
const authConfigMock = vi.fn();
const typingStartMock = vi.fn();
const typingStopMock = vi.fn();
const streamUpdateInformativeMock = vi.fn(async () => {});
const streamIsNativeStreamingActiveMock = vi.fn(() => true);
const sendChunkedReplyMock = vi.fn(async () => {});
const continueConversationAsyncMock = vi.fn();
const buildTeamsAttachmentContextMock = vi.fn(async () => []);
const maybeHandleMSTeamsFileConsentInvokeMock = vi.fn(async () => false);
const getMemoryValueMock = vi.fn();
const setMemoryValueMock = vi.fn();
const cleanIncomingContentMock = vi.fn(() => 'Hi!');
const extractPrimaryTextMock = vi.fn(() => 'Hi!');
const parseCommandMock = vi.fn(() => ({
  args: [],
  command: '',
  isCommand: false,
}));
const loggerDebugMock = vi.fn();
const loggerErrorMock = vi.fn();
const loggerInfoMock = vi.fn();
const loggerWarnMock = vi.fn();
const cloudAdapters: Array<{ onTurnError?: unknown }> = [];
let msteamsAppPassword = 'teams-secret';
let msteamsEnabled = true;
let msteamsTenantId = 'teams-tenant-id';

function makeRequest(body: unknown): IncomingMessage {
  return Object.assign(
    Readable.from([Buffer.from(JSON.stringify(body), 'utf8')]),
    {
      method: 'POST',
      url: '/api/msteams/messages',
      headers: {
        authorization: 'Bearer test-token',
      },
    },
  ) as IncomingMessage;
}

function makeRawRequest(body: string): IncomingMessage {
  return Object.assign(Readable.from([Buffer.from(body, 'utf8')]), {
    method: 'POST',
    url: '/api/msteams/messages',
    headers: {
      authorization: 'Bearer test-token',
    },
  }) as IncomingMessage;
}

function makeResponse(): ServerResponse {
  const headers = new Map<string, string>();
  const response = {
    socket: {},
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    body: '',
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    hasHeader(name: string) {
      return headers.has(name.toLowerCase());
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    write(chunk: unknown) {
      response.headersSent = true;
      response.body += Buffer.isBuffer(chunk)
        ? chunk.toString('utf8')
        : String(chunk);
      return true;
    },
    end(chunk?: unknown) {
      if (chunk != null) {
        response.write(chunk);
      }
      response.headersSent = true;
      response.writableEnded = true;
    },
  };
  return response as unknown as ServerResponse;
}

function makeStoredConversationReference() {
  return {
    channelId: 'conversation-123',
    isDm: true,
    reference: {
      bot: { id: 'bot-id' },
      channelId: 'msteams',
      conversation: {
        id: 'conversation-123',
        conversationType: 'personal',
      },
      locale: 'de-DE',
      serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
      user: { id: 'user-id', name: 'User' },
    },
    replyStyle: 'thread' as const,
    replyToId: 'incoming-1',
  };
}

async function importRuntime() {
  vi.resetModules();

  vi.doMock('@microsoft/agents-hosting', () => ({
    CloudAdapter: class {
      onTurnError?: unknown;

      constructor(config: unknown) {
        authConfigMock(config);
        cloudAdapters.push(this);
      }

      authorizeRequest = authorizeRequestMock;
      process = processMock;
      continueConversation = continueConversationAsyncMock;
    },
  }));
  vi.doMock('../src/channels/msteams/connector.js', () => ({
    requireMSTeamsConnectorClient: () => ({
      getConversationMember: getMemberMock,
    }),
  }));
  vi.doMock('@microsoft/agents-activity', () => ({
    ActivityTypes: {
      Message: 'message',
      MessageReaction: 'messageReaction',
    },
  }));
  vi.doMock('../src/config/config.js', () => ({
    APP_VERSION: '0.7.1',
    DATA_DIR: '/tmp/hybridclaw-test-data',
    HYBRIDAI_API_KEY: '',
    HYBRIDAI_BASE_URL: '',
    MSTEAMS_APP_ID: 'teams-app-id',
    get MSTEAMS_APP_PASSWORD() {
      return msteamsAppPassword;
    },
    get MSTEAMS_ENABLED() {
      return msteamsEnabled;
    },
    get MSTEAMS_TENANT_ID() {
      return msteamsTenantId;
    },
  }));
  vi.doMock('../src/logger.js', () => ({
    logger: {
      debug: loggerDebugMock,
      error: loggerErrorMock,
      info: loggerInfoMock,
      warn: loggerWarnMock,
    },
  }));
  vi.doMock('../src/memory/db.js', async () => {
    const actual = await vi.importActual('../src/memory/db.js');
    return {
      ...actual,
      getMemoryValue: getMemoryValueMock,
      setMemoryValue: setMemoryValueMock,
    };
  });
  vi.doMock('../src/memory/channel-users.js', () => ({
    observeChannelUser: observeUserMock,
    findChannelUserEmail: findUserEmailMock,
  }));
  vi.doMock('../src/channels/msteams/user-routing.js', () => ({
    resolveMSTeamsUserAgent: resolveUserAgentMock,
    ensureMSTeamsPersonalAgent: ensurePersonalAgentMock,
  }));
  vi.doMock('../src/channels/msteams/attachments.js', () => ({
    buildTeamsAttachmentContext: buildTeamsAttachmentContextMock,
    maybeHandleMSTeamsFileConsentInvoke:
      maybeHandleMSTeamsFileConsentInvokeMock,
    buildTeamsUploadedFileAttachment: vi.fn(async () => ({
      contentType: 'image/png',
      contentUrl: 'https://example.com/attachment.png',
      name: 'attachment.png',
    })),
  }));
  vi.doMock('../src/channels/msteams/delivery.js', () => ({
    sendChunkedReply: sendChunkedReplyMock,
  }));
  vi.doMock('../src/channels/msteams/inbound.js', () => ({
    buildSessionIdFromActivity: buildSessionIdMock,
    cleanIncomingContent: cleanIncomingContentMock,
    extractPrimaryText: extractPrimaryTextMock,
    extractActorIdentity: vi.fn(() => ({
      aadObjectId: 'User-AAD-ID',
      displayName: 'User',
      userId: 'user-id',
      username: 'user',
    })),
    extractTeamsTeamId: vi.fn(() => null),
    hasBotMention: vi.fn(() => false),
    resolveTeamsConversationKind: vi.fn(() => 'personal'),
    parseCommand: parseCommandMock,
  }));
  vi.doMock('../src/channels/msteams/send-permissions.js', () => ({
    resolveMSTeamsChannelPolicy: channelPolicyMock,
  }));
  vi.doMock('../src/channels/msteams/stream.js', () => ({
    MSTeamsStreamManager: class {
      updateInformative = streamUpdateInformativeMock;
      isNativeStreamingActive = streamIsNativeStreamingActiveMock;
    },
  }));
  vi.doMock('../src/channels/msteams/typing.js', () => ({
    createMSTeamsTypingController: vi.fn(() => ({
      start: typingStartMock,
      stop: typingStopMock,
    })),
  }));

  return import('../src/channels/msteams/runtime.js');
}

afterEach(() => {
  processMock.mockReset();
  authorizeRequestMock
    .mockReset()
    .mockImplementation(async (_req, _res, next) => next());
  authConfigMock.mockReset();
  typingStartMock.mockReset();
  typingStopMock.mockReset();
  streamUpdateInformativeMock.mockReset();
  streamUpdateInformativeMock.mockResolvedValue(undefined);
  streamIsNativeStreamingActiveMock.mockReset();
  streamIsNativeStreamingActiveMock.mockReturnValue(true);
  sendChunkedReplyMock.mockReset();
  continueConversationAsyncMock.mockReset();
  buildTeamsAttachmentContextMock.mockReset();
  buildTeamsAttachmentContextMock.mockResolvedValue([]);
  maybeHandleMSTeamsFileConsentInvokeMock.mockReset();
  maybeHandleMSTeamsFileConsentInvokeMock.mockResolvedValue(false);
  getMemoryValueMock.mockReset();
  getMemoryValueMock.mockReturnValue(null);
  setMemoryValueMock.mockReset();
  cleanIncomingContentMock.mockReset();
  cleanIncomingContentMock.mockReturnValue('Hi!');
  parseCommandMock.mockReset();
  parseCommandMock.mockReturnValue({
    args: [],
    command: '',
    isCommand: false,
  });
  extractPrimaryTextMock.mockReset();
  extractPrimaryTextMock.mockReturnValue('Hi!');
  loggerDebugMock.mockReset();
  loggerErrorMock.mockReset();
  loggerInfoMock.mockReset();
  loggerWarnMock.mockReset();
  cloudAdapters.length = 0;
  observeUserMock.mockClear();
  findUserEmailMock.mockReset().mockReturnValue(null);
  getMemberMock.mockReset().mockResolvedValue({ email: 'user@example.com' });
  resolveUserAgentMock.mockReset().mockReturnValue('main');
  ensurePersonalAgentMock.mockReset().mockReturnValue(null);
  channelPolicyMock.mockReset().mockReturnValue({
    allowed: true,
    replyStyle: 'thread',
    requireMention: false,
    tools: [],
  });
  buildSessionIdMock.mockReset().mockReturnValue('teams:dm:user');
  msteamsAppPassword = 'teams-secret';
  msteamsEnabled = true;
  msteamsTenantId = 'teams-tenant-id';
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('Microsoft Teams runtime webhook adapter', () => {
  test('rejects webhook traffic after an initialized channel is disabled', async () => {
    const runtime = await importRuntime();
    runtime.initMSTeams(
      vi.fn(async () => {}),
      vi.fn(async () => {}),
    );
    expect(cloudAdapters).toHaveLength(1);

    processMock.mockResolvedValue(undefined);
    await runtime.handleMSTeamsWebhook(
      makeRequest({ type: 'message', text: 'hello' }),
      makeResponse(),
    );
    expect(processMock).toHaveBeenCalledOnce();
    processMock.mockClear();

    msteamsEnabled = false;
    const response = makeResponse();
    await runtime.handleMSTeamsWebhook(
      makeRequest({ type: 'message', text: 'hello' }),
      response,
    );
    expect(response.statusCode).toBe(422);
    expect(processMock).not.toHaveBeenCalled();
  });
  test.each(['message', 'command'])(
    'routes an allowed %s to the selected agent',
    async (kind) => {
      resolveUserAgentMock.mockReturnValue('sales');
      if (kind === 'command')
        parseCommandMock.mockReturnValue({
          isCommand: true,
          command: 'status',
          args: [],
        });
      processMock.mockImplementation(async (_req, _res, logic) =>
        logic({
          activity: {
            type: 'message',
            text: 'Hi',
            conversation: { id: 'conversation-a' },
            from: { id: '29:user-a' },
          },
          turnState: new Map(),
        }),
      );
      const runtime = await importRuntime();
      const onMessage = vi.fn(async () => {});
      const onCommand = vi.fn(async () => {});
      runtime.initMSTeams(onMessage, onCommand);
      await runtime.handleMSTeamsWebhook(makeRequest({}), makeResponse());
      expect(resolveUserAgentMock).toHaveBeenCalledWith(
        'teams-tenant-id',
        'user-id',
        'personal',
      );
      expect(ensurePersonalAgentMock).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'teams-tenant-id',
          userId: 'user-id',
          entraObjectId: 'User-AAD-ID',
          teamsUserId: '29:user-a',
        }),
      );
      expect(buildSessionIdMock).toHaveBeenCalledWith(
        expect.anything(),
        'sales',
      );
      expect(getMemberMock).toHaveBeenCalledWith('29:user-a', 'conversation-a');
      expect(observeUserMock).toHaveBeenCalledWith(
        expect.objectContaining({
          channelKind: 'msteams',
          profile: { teamsUserId: '29:user-a', entraObjectId: 'user-aad-id' },
          email: 'user@example.com',
          isMessage: kind === 'message',
        }),
      );
      if (kind === 'message')
        expect(onMessage.mock.calls[0]?.at(-1)).toMatchObject({
          agentId: 'sales',
        });
      else
        expect(onCommand.mock.calls[0]?.at(-1)).toEqual({
          agentId: 'sales',
          tenantId: 'teams-tenant-id',
        });
    },
  );

  test('looks up team channel members in the team roster', async () => {
    processMock.mockImplementation(async (_req, _res, logic) =>
      logic({
        activity: {
          type: 'message',
          text: 'Hi',
          conversation: { id: '19:channel@thread.tacv2;messageid=1' },
          from: { id: '29:user-a' },
        },
        turnState: new Map(),
      }),
    );
    const runtime = await importRuntime();
    const inbound = await import('../src/channels/msteams/inbound.js');
    vi.mocked(inbound.extractTeamsTeamId).mockReturnValue(
      '19:team@thread.tacv2',
    );
    vi.mocked(inbound.resolveTeamsConversationKind).mockReturnValue('channel');
    runtime.initMSTeams(
      vi.fn(async () => {}),
      vi.fn(async () => {}),
    );
    await runtime.handleMSTeamsWebhook(makeRequest({}), makeResponse());
    expect(getMemberMock).toHaveBeenCalledWith(
      '29:user-a',
      '19:team@thread.tacv2',
    );
  });

  test.each(['known', 'failed'])(
    'records no email when the member lookup is %s',
    async (reason) => {
      if (reason === 'known')
        findUserEmailMock.mockReturnValue('user@example.com');
      else getMemberMock.mockRejectedValue(new Error('member not found'));
      processMock.mockImplementation(async (_req, _res, logic) =>
        logic({
          activity: {
            type: 'message',
            text: 'Hi',
            conversation: { id: 'conversation-a' },
            from: { id: '29:user-a' },
          },
          turnState: new Map(),
        }),
      );
      const runtime = await importRuntime();
      const onMessage = vi.fn(async () => {});
      runtime.initMSTeams(
        onMessage,
        vi.fn(async () => {}),
      );
      await runtime.handleMSTeamsWebhook(makeRequest({}), makeResponse());
      expect(getMemberMock).toHaveBeenCalledTimes(reason === 'known' ? 0 : 1);
      expect(observeUserMock).toHaveBeenCalledWith(
        expect.objectContaining({ email: null }),
      );
      expect(onMessage).toHaveBeenCalled();
    },
  );

  test.each(['denied', 'wrong-tenant', 'unmentioned'])(
    'does not record or route a %s activity',
    async (reason) => {
      if (reason === 'denied')
        channelPolicyMock.mockReturnValue({
          allowed: false,
          replyStyle: 'thread',
          requireMention: false,
          tools: [],
        });
      processMock.mockImplementation(async (_req, _res, logic) =>
        logic({
          activity: {
            type: 'message',
            text: 'Hi',
            conversation: { id: 'conversation-a' },
            channelData:
              reason === 'wrong-tenant'
                ? { tenant: { id: 'another-tenant' } }
                : undefined,
          },
          turnState: new Map(),
        }),
      );
      const runtime = await importRuntime();
      if (reason === 'unmentioned') {
        const inbound = await import('../src/channels/msteams/inbound.js');
        vi.mocked(inbound.resolveTeamsConversationKind).mockReturnValue(
          'group',
        );
        channelPolicyMock.mockReturnValue({
          allowed: true,
          replyStyle: 'thread',
          requireMention: true,
          tools: [],
        });
      }
      const onMessage = vi.fn(async () => {});
      runtime.initMSTeams(
        onMessage,
        vi.fn(async () => {}),
      );
      await runtime.handleMSTeamsWebhook(makeRequest({}), makeResponse());
      expect(observeUserMock).not.toHaveBeenCalled();
      expect(resolveUserAgentMock).not.toHaveBeenCalled();
      expect(onMessage).not.toHaveBeenCalled();
    },
  );

  test('without a configured tenant, activities are delivered but not recorded or routed', async () => {
    msteamsTenantId = '';
    processMock.mockImplementation(async (_req, _res, logic) =>
      logic({
        activity: {
          type: 'message',
          text: 'Hi',
          conversation: { id: 'conversation-a', tenantId: 'real-tenant' },
          from: { id: '29:user-a' },
          channelData: { tenant: { id: 'real-tenant' } },
        },
        turnState: new Map(),
      }),
    );
    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    runtime.initMSTeams(
      onMessage,
      vi.fn(async () => {}),
    );
    await runtime.handleMSTeamsWebhook(makeRequest({}), makeResponse());
    expect(loggerWarnMock).not.toHaveBeenCalledWith(
      'Ignored Teams activity from a different tenant.',
    );
    expect(observeUserMock).not.toHaveBeenCalled();
    expect(resolveUserAgentMock).toHaveBeenCalledWith(
      '',
      'user-id',
      'personal',
    );
    expect(ensurePersonalAgentMock).not.toHaveBeenCalled();
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage.mock.calls[0]?.at(-1)).toMatchObject({
      agentId: 'main',
      tenantId: '',
    });
  });

  test('group activities route with their conversation kind and never provision personal agents', async () => {
    processMock.mockImplementation(async (_req, _res, logic) =>
      logic({
        activity: {
          type: 'message',
          text: 'Hi',
          conversation: { id: '19:group-a' },
          from: { id: '29:user-a' },
        },
        turnState: new Map(),
      }),
    );
    const runtime = await importRuntime();
    const inbound = await import('../src/channels/msteams/inbound.js');
    vi.mocked(inbound.resolveTeamsConversationKind).mockReturnValue('group');
    const onMessage = vi.fn(async () => {});
    runtime.initMSTeams(
      onMessage,
      vi.fn(async () => {}),
    );
    await runtime.handleMSTeamsWebhook(makeRequest({}), makeResponse());
    expect(resolveUserAgentMock).toHaveBeenCalledWith(
      'teams-tenant-id',
      'user-id',
      'group',
    );
    expect(ensurePersonalAgentMock).not.toHaveBeenCalled();
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  test('a failed personal agent provisioning is logged and the turn still runs', async () => {
    ensurePersonalAgentMock.mockImplementation(() => {
      throw new Error('parent missing');
    });
    processMock.mockImplementation(async (_req, _res, logic) =>
      logic({
        activity: {
          type: 'message',
          text: 'Hi',
          conversation: { id: 'conversation-a' },
          from: { id: '29:user-a' },
        },
        turnState: new Map(),
      }),
    );
    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    runtime.initMSTeams(
      onMessage,
      vi.fn(async () => {}),
    );
    await runtime.handleMSTeamsWebhook(makeRequest({}), makeResponse());
    expect(loggerWarnMock).toHaveBeenCalledWith(
      expect.anything(),
      'Personal Teams agent provisioning failed',
    );
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  test('an unavailable mapping fails without dispatching to the default agent', async () => {
    resolveUserAgentMock.mockImplementation(() => {
      throw new Error('Assigned agent unavailable');
    });
    processMock.mockImplementation(async (_req, _res, logic) =>
      logic({
        activity: {
          type: 'message',
          text: 'Hi',
          conversation: { id: 'conversation-a' },
        },
        turnState: new Map(),
      }),
    );
    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    const onCommand = vi.fn(async () => {});
    runtime.initMSTeams(onMessage, onCommand);
    await runtime.handleMSTeamsWebhook(makeRequest({}), makeResponse());
    expect(onMessage).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
    expect(sendChunkedReplyMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Assigned agent unavailable' }),
    );
  });

  test('rebuilds the adapter after the app password rotates', async () => {
    processMock.mockResolvedValue(undefined);

    const runtime = await importRuntime();
    await runtime.handleMSTeamsWebhook(
      makeRequest({ type: 'message', text: 'First' }),
      makeResponse(),
    );

    msteamsAppPassword = 'rotated-teams-secret';
    await runtime.handleMSTeamsWebhook(
      makeRequest({ type: 'message', text: 'Second' }),
      makeResponse(),
    );

    expect(cloudAdapters).toHaveLength(2);
    expect(authConfigMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientId: 'teams-app-id',
        clientSecret: 'rotated-teams-secret',
        tenantId: 'teams-tenant-id',
        validateIssuer: true,
      }),
    );
  });

  test('parses the raw request body and adapts the Node response for the Teams SDK', async () => {
    processMock.mockResolvedValue(undefined);

    const runtime = await importRuntime();
    const req = makeRequest({ type: 'message', text: 'Hi!' });
    const res = makeResponse();

    await runtime.handleMSTeamsWebhook(req, res);

    expect(processMock).toHaveBeenCalledTimes(1);
    const [adapterReq, adapterRes] = processMock.mock.calls[0] as [
      { body?: unknown },
      {
        setHeader: (name: string, value: string) => unknown;
        status: (statusCode: number) => unknown;
        send: (body?: unknown) => unknown;
        end: (chunk?: unknown) => unknown;
      },
    ];

    expect(adapterReq.body).toEqual({ type: 'message', text: 'Hi!' });
    expect(typeof adapterRes.setHeader).toBe('function');
    expect(typeof adapterRes.status).toBe('function');
    expect(typeof adapterRes.send).toBe('function');
    expect(typeof adapterRes.end).toBe('function');

    adapterRes
      .status(202)
      .setHeader('content-type', 'application/json; charset=utf-8')
      .send({ ok: true })
      .end();

    expect(res.statusCode).toBe(202);
    expect(res.getHeader('content-type')).toBe(
      'application/json; charset=utf-8',
    );
    expect(res.body).toBe('{"ok":true}');
    expect(res.writableEnded).toBe(true);
  });

  test('configures single-tenant credentials when a tenant id is present', async () => {
    processMock.mockResolvedValue(undefined);

    const runtime = await importRuntime();
    const req = makeRequest({ type: 'message', text: 'Hi!' });
    const res = makeResponse();

    await runtime.handleMSTeamsWebhook(req, res);

    expect(authConfigMock).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: 'teams-app-id',
        clientSecret: 'teams-secret',
        tenantId: 'teams-tenant-id',
        validateIssuer: true,
      }),
    );
  });

  test('does not process a webhook when JWT middleware refuses it', async () => {
    authorizeRequestMock.mockImplementationOnce(async (_req, res) => {
      res.status(401).send({ error: 'unauthorized' });
    });
    const runtime = await importRuntime();
    const res = makeResponse();
    await runtime.handleMSTeamsWebhook(makeRequest({ type: 'message' }), res);
    expect(res.statusCode).toBe(401);
    expect(res.writableEnded).toBe(true);
    expect(processMock).not.toHaveBeenCalled();
    expect(maybeHandleMSTeamsFileConsentInvokeMock).not.toHaveBeenCalled();
    expect(getMemberMock).not.toHaveBeenCalled();
    expect(loggerWarnMock).toHaveBeenCalledWith(
      { statusCode: 401 },
      'Rejected Teams webhook due to Teams authentication failure',
    );
  });

  test('authenticates before processing the same request', async () => {
    authorizeRequestMock.mockImplementationOnce(async (req, _res, next) => {
      req.user = { aud: 'teams-app-id' };
      next();
    });
    processMock.mockImplementationOnce(async (req) => {
      expect(req.user).toEqual({ aud: 'teams-app-id' });
    });
    const runtime = await importRuntime();
    await runtime.handleMSTeamsWebhook(
      makeRequest({ type: 'message' }),
      makeResponse(),
    );
    expect(authorizeRequestMock).toHaveBeenCalledOnce();
    expect(processMock).toHaveBeenCalledOnce();
    expect(authorizeRequestMock.mock.invocationCallOrder[0]).toBeLessThan(
      processMock.mock.invocationCallOrder[0],
    );
  });

  test('propagates processing errors after successful authentication', async () => {
    const error = Object.assign(new Error('processing failed'), {
      statusCode: 401,
    });
    processMock.mockRejectedValue(error);
    const runtime = await importRuntime();
    await expect(
      runtime.handleMSTeamsWebhook(
        makeRequest({ type: 'message' }),
        makeResponse(),
      ),
    ).rejects.toBe(error);
  });

  test('returns 400 for malformed webhook JSON bodies before adapter processing', async () => {
    processMock.mockResolvedValue(undefined);

    const runtime = await importRuntime();
    const req = makeRawRequest('{not-valid-json');
    const res = makeResponse();

    await expect(
      runtime.handleMSTeamsWebhook(req, res),
    ).resolves.toBeUndefined();

    expect(processMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('valid JSON');
    expect(res.writableEnded).toBe(true);
  });

  test('fails fast when Teams runtime is initialized without handlers', async () => {
    const runtime = await importRuntime();

    expect(() =>
      runtime.initMSTeams(
        undefined as never,
        vi.fn(async () => {}),
      ),
    ).toThrow(
      'Teams runtime requires both message and command handlers during initialization.',
    );
    expect(() =>
      runtime.initMSTeams(
        vi.fn(async () => {}),
        undefined as never,
      ),
    ).toThrow(
      'Teams runtime requires both message and command handlers during initialization.',
    );
  });

  test('dispatches Teams message reactions to the reaction handler', async () => {
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'messageReaction',
            replyToId: 'bot-activity-9',
            conversation: { id: 'conversation-123' },
            recipient: { id: 'bot-id' },
            from: { id: 'user-id', name: 'User' },
            reactionsAdded: [{ type: 'like' }],
            reactionsRemoved: [{ type: 'heart' }],
          },
          turnState: new Map(),
        });
      },
    );

    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    const onCommand = vi.fn(async () => {});
    const onReaction = vi.fn(async () => {});
    runtime.initMSTeams(onMessage, onCommand, onReaction);

    const req = makeRequest({ type: 'messageReaction' });
    const res = makeResponse();
    await runtime.handleMSTeamsWebhook(req, res);

    expect(onReaction).toHaveBeenCalledWith({
      sessionId: 'teams:dm:user',
      channelId: 'conversation-123',
      userId: 'user-id',
      username: 'User',
      activityId: 'bot-activity-9',
      added: ['like'],
      removed: ['heart'],
    });
    expect(onMessage).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
  });

  test('consumes Teams message reactions without a registered handler', async () => {
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'messageReaction',
            replyToId: 'bot-activity-9',
            conversation: { id: 'conversation-123' },
            reactionsAdded: [{ type: 'like' }],
          },
          turnState: new Map(),
        });
      },
    );

    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    const onCommand = vi.fn(async () => {});
    runtime.initMSTeams(onMessage, onCommand);

    const req = makeRequest({ type: 'messageReaction' });
    const res = makeResponse();
    await runtime.handleMSTeamsWebhook(req, res);

    expect(onMessage).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
  });

  test('starts Teams typing while command messages are handled', async () => {
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'message',
            text: '/approve 3',
            conversation: { id: 'conversation-123' },
            recipient: { id: 'bot-id' },
          },
          sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
          turnState: new Map(),
        });
      },
    );
    parseCommandMock.mockReturnValue({
      args: ['3'],
      command: 'approve',
      isCommand: true,
    });

    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    const onCommand = vi.fn(async () => {});
    runtime.initMSTeams(onMessage, onCommand);

    const req = makeRequest({ type: 'message', text: '/approve 3' });
    const res = makeResponse();

    await runtime.handleMSTeamsWebhook(req, res);

    expect(onCommand).toHaveBeenCalledWith(
      'teams:dm:user',
      null,
      'conversation-123',
      'user-id',
      'User',
      ['approve', '3'],
      expect.any(Function),
      { agentId: 'main', tenantId: 'teams-tenant-id' },
    );
    expect(typingStartMock).toHaveBeenCalledTimes(1);
    expect(typingStopMock).toHaveBeenCalledTimes(1);
  });

  test('parses Teams commands from the primary message text only', async () => {
    processMock.mockImplementation(
      async (
        req: { body?: Record<string, unknown> },
        _res,
        logic: (context: unknown) => Promise<void>,
      ) => {
        await logic({
          activity: req.body,
          sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
          turnState: new Map(),
        });
      },
    );
    extractPrimaryTextMock.mockReturnValue('/approve 2');
    parseCommandMock.mockImplementation((value: string) => {
      expect(value).toBe('/approve 2');
      return {
        args: ['2'],
        command: 'approve',
        isCommand: true,
      };
    });

    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    const onCommand = vi.fn(async () => {});
    runtime.initMSTeams(onMessage, onCommand);

    const req = makeRequest({
      type: 'message',
      text: '/approve 2',
      conversation: { id: 'conversation-123' },
      recipient: { id: 'bot-id' },
      attachments: [
        {
          contentType: 'text/html',
          content: '<p>/approve 2</p>',
        },
      ],
    });
    const res = makeResponse();

    await runtime.handleMSTeamsWebhook(req, res);

    expect(onCommand).toHaveBeenCalledWith(
      'teams:dm:user',
      null,
      'conversation-123',
      'user-id',
      'User',
      ['approve', '2'],
      expect.any(Function),
      { agentId: 'main', tenantId: 'teams-tenant-id' },
    );
  });

  test('does not start Teams typing for quick local commands like clear', async () => {
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'message',
            text: '/clear',
            conversation: { id: 'conversation-123' },
            recipient: { id: 'bot-id' },
          },
          sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
          turnState: new Map(),
        });
      },
    );
    parseCommandMock.mockReturnValue({
      args: [],
      command: 'clear',
      isCommand: true,
    });

    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    const onCommand = vi.fn(async () => {});
    runtime.initMSTeams(onMessage, onCommand);

    const req = makeRequest({ type: 'message', text: '/clear' });
    const res = makeResponse();

    await runtime.handleMSTeamsWebhook(req, res);

    expect(onCommand).toHaveBeenCalledWith(
      'teams:dm:user',
      null,
      'conversation-123',
      'user-id',
      'User',
      ['clear'],
      expect.any(Function),
      { agentId: 'main', tenantId: 'teams-tenant-id' },
    );
    expect(typingStartMock).not.toHaveBeenCalled();
    expect(typingStopMock).not.toHaveBeenCalled();
  });

  test('starts a native Teams informative stream for direct messages', async () => {
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'message',
            text: 'Hello',
            conversation: {
              id: 'conversation-123',
              conversationType: 'personal',
            },
            recipient: { id: 'bot-id' },
          },
          sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
          turnState: new Map(),
        });
      },
    );

    const runtime = await importRuntime();
    runtime.initMSTeams(
      vi.fn(async () => {}),
      vi.fn(async () => {}),
    );

    await runtime.handleMSTeamsWebhook(
      makeRequest({ type: 'message', text: 'Hello' }),
      makeResponse(),
    );

    expect(streamUpdateInformativeMock).toHaveBeenCalledWith();
    expect(typingStartMock).not.toHaveBeenCalled();
    expect(typingStopMock).not.toHaveBeenCalled();
  });

  test('awaits Teams attachment context before invoking the message handler', async () => {
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'message',
            text: 'What is on this image?',
            conversation: { id: 'conversation-123' },
            recipient: { id: 'bot-id' },
          },
          sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
          turnState: new Map(),
        });
      },
    );
    buildTeamsAttachmentContextMock.mockResolvedValueOnce([
      {
        filename: 'teams-image.png',
        mimeType: 'image/png',
        originalUrl: 'https://example.com/teams-image.png',
        path: '/tmp/teams-image.png',
        sizeBytes: 3,
        url: 'https://example.com/teams-image.png',
      },
    ]);

    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    const onCommand = vi.fn(async () => {});
    runtime.initMSTeams(onMessage, onCommand);

    const req = makeRequest({
      type: 'message',
      text: 'What is on this image?',
    });
    const res = makeResponse();

    await runtime.handleMSTeamsWebhook(req, res);

    expect(onMessage).toHaveBeenCalledWith(
      'teams:dm:user',
      null,
      'conversation-123',
      'user-id',
      'User',
      'Hi!',
      [
        {
          filename: 'teams-image.png',
          mimeType: 'image/png',
          originalUrl: 'https://example.com/teams-image.png',
          path: '/tmp/teams-image.png',
          sizeBytes: 3,
          url: 'https://example.com/teams-image.png',
        },
      ],
      expect.any(Function),
      expect.any(Object),
    );
  });

  test('forwards attachment-only Teams uploads to the message handler', async () => {
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'message',
            text: '',
            attachments: [
              {
                contentType:
                  'application/vnd.microsoft.teams.file.download.info',
                name: 'project-notes.md',
              },
            ],
            conversation: { id: 'conversation-123' },
            recipient: { id: 'bot-id' },
          },
          sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
          turnState: new Map(),
        });
      },
    );
    cleanIncomingContentMock.mockReturnValueOnce('');
    buildTeamsAttachmentContextMock.mockResolvedValueOnce([
      {
        filename: 'project-notes.md',
        mimeType: 'text/markdown',
        originalUrl: 'https://example.com/project-notes.md',
        path: '/uploaded-media-cache/2026-08-21/project-notes.md',
        sizeBytes: 42,
        url: 'https://example.com/project-notes.md',
      },
    ]);

    const runtime = await importRuntime();
    const onMessage = vi.fn(async () => {});
    const onCommand = vi.fn(async () => {});
    runtime.initMSTeams(onMessage, onCommand);

    await runtime.handleMSTeamsWebhook(
      makeRequest({ type: 'message', text: '' }),
      makeResponse(),
    );

    expect(onMessage).toHaveBeenCalledWith(
      'teams:dm:user',
      null,
      'conversation-123',
      'user-id',
      'User',
      '',
      [
        {
          filename: 'project-notes.md',
          mimeType: 'text/markdown',
          originalUrl: 'https://example.com/project-notes.md',
          path: '/uploaded-media-cache/2026-08-21/project-notes.md',
          sizeBytes: 42,
          url: 'https://example.com/project-notes.md',
        },
      ],
      expect.any(Function),
      expect.any(Object),
    );
  });

  test('persists a Teams conversation reference for accepted inbound messages', async () => {
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'message',
            text: 'persist this',
            id: 'incoming-1',
            channelId: 'msteams',
            from: { id: 'user-id', name: 'User' },
            locale: 'de-DE',
            serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
            conversation: {
              id: 'conversation-123',
              conversationType: 'personal',
            },
            recipient: { id: 'bot-id' },
          },
          sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
          turnState: new Map(),
        });
      },
    );

    const runtime = await importRuntime();
    runtime.initMSTeams(
      vi.fn(async () => {}),
      vi.fn(async () => {}),
    );

    const req = makeRequest({ type: 'message', text: 'persist this' });
    const res = makeResponse();

    await runtime.handleMSTeamsWebhook(req, res);

    expect(setMemoryValueMock).toHaveBeenCalledWith(
      'teams:dm:user',
      'msteams:conversation-reference',
      expect.objectContaining({
        channelId: 'conversation-123',
        isDm: true,
        reference: expect.objectContaining({
          bot: { id: 'bot-id' },
          channelId: 'msteams',
          conversation: expect.objectContaining({
            id: 'conversation-123',
          }),
          serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
          user: { id: 'user-id', name: 'User' },
        }),
        replyStyle: 'thread',
        replyToId: 'incoming-1',
      }),
    );
  });

  test('routes Teams DM attachment sends as top-level replies', async () => {
    continueConversationAsyncMock.mockImplementation(
      async (
        _appId,
        _reference,
        logic: (context: unknown) => Promise<void>,
      ) => {
        await logic({
          sendActivities: vi.fn(async () => [{ id: 'reply-2' }]),
        });
      },
    );
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'message',
            text: 'upload this',
            id: 'incoming-1',
            channelId: 'msteams',
            from: { id: 'user-id', name: 'User' },
            serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
            conversation: {
              id: 'conversation-123',
              conversationType: 'personal',
            },
            recipient: { id: 'bot-id' },
          },
          sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
          sendActivities: vi.fn(async () => [{ id: 'reply-1' }]),
          turnState: new Map(),
        });
      },
    );

    const runtime = await importRuntime();
    const onMessage = vi.fn(async (sessionId: string) => {
      await runtime.sendToActiveMSTeamsSession({
        sessionId,
        text: '',
        filePath: '/tmp/hybridclaw-homepage.png',
      });
    });
    const onCommand = vi.fn(async () => {});
    runtime.initMSTeams(onMessage, onCommand);

    const req = makeRequest({ type: 'message', text: 'upload this' });
    const res = makeResponse();

    await runtime.handleMSTeamsWebhook(req, res);

    expect(continueConversationAsyncMock).toHaveBeenCalledWith(
      'teams-app-id',
      expect.objectContaining({
        channelId: 'msteams',
        conversation: {
          id: 'conversation-123',
          conversationType: 'personal',
        },
        serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
      }),
      expect.any(Function),
    );
    expect(sendChunkedReplyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '',
        replyStyle: 'top-level',
        replyToId: null,
      }),
    );
  });

  test('falls back to a stored Teams conversation reference when the active session is gone', async () => {
    continueConversationAsyncMock.mockImplementation(
      async (
        _appId,
        _reference,
        logic: (context: unknown) => Promise<void>,
      ) => {
        await logic({
          sendActivity: vi.fn(async () => ({ id: 'reply-2' })),
        });
      },
    );
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        await logic({
          activity: {
            type: 'message',
            text: 'hello',
            id: 'incoming-1',
            channelId: 'msteams',
            from: { id: 'user-id', name: 'User' },
            locale: 'de-DE',
            serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
            conversation: {
              id: 'conversation-123',
              conversationType: 'personal',
            },
            recipient: { id: 'bot-id' },
          },
          sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
          turnState: new Map(),
        });
      },
    );
    getMemoryValueMock.mockReturnValue(makeStoredConversationReference());

    const runtime = await importRuntime();
    runtime.initMSTeams(
      vi.fn(async () => {}),
      vi.fn(async () => {}),
    );

    const req = makeRequest({ type: 'message', text: 'hello' });
    const res = makeResponse();
    await runtime.handleMSTeamsWebhook(req, res);

    expect(runtime.hasActiveMSTeamsSession('teams:dm:user')).toBe(false);

    await runtime.sendToActiveMSTeamsSession({
      sessionId: 'teams:dm:user',
      text: 'retry after restart',
    });

    expect(continueConversationAsyncMock).toHaveBeenCalledWith(
      'teams-app-id',
      expect.objectContaining({
        agent: { id: 'bot-id' },
        channelId: 'msteams',
        conversation: {
          id: 'conversation-123',
          conversationType: 'personal',
        },
        serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
      }),
      expect.any(Function),
    );
    expect(sendChunkedReplyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        replyStyle: 'thread',
        replyToId: 'incoming-1',
        text: 'retry after restart',
      }),
    );
  });

  test('keeps the turn open until a send that borrowed its context finishes', async () => {
    let finishSend = () => {};
    const sendGate = new Promise<void>((resolve) => {
      finishSend = resolve;
    });
    sendChunkedReplyMock.mockImplementation((async (params: {
      turnContext: { responded?: boolean };
    }) => {
      await sendGate;
      params.turnContext.responded = true;
    }) as () => Promise<void>);
    processMock.mockImplementation(
      async (_req, _res, logic: (context: unknown) => Promise<void>) => {
        const { proxy, revoke } = Proxy.revocable(
          {
            activity: {
              type: 'message',
              text: 'hello',
              id: 'incoming-1',
              channelId: 'msteams',
              from: { id: 'user-id', name: 'User' },
              serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
              conversation: {
                id: 'conversation-123',
                conversationType: 'personal',
              },
              recipient: { id: 'bot-id' },
            },
            sendActivity: vi.fn(async () => ({ id: 'reply-1' })),
            turnState: new Map(),
          },
          {},
        );
        try {
          await logic(proxy);
        } finally {
          revoke();
        }
      },
    );

    const runtime = await importRuntime();
    let send: Promise<unknown> | undefined;
    runtime.initMSTeams(
      vi.fn(async (sessionId: string) => {
        send = runtime.sendToActiveMSTeamsSession({ sessionId, text: 'later' });
      }),
      vi.fn(async () => {}),
    );

    const turn = runtime.handleMSTeamsWebhook(
      makeRequest({ type: 'message', text: 'hello' }),
      makeResponse(),
    );
    await vi.waitFor(() => expect(sendChunkedReplyMock).toHaveBeenCalled());
    finishSend();
    await turn;

    await expect(send).resolves.toEqual({
      attachmentCount: 0,
      channelId: expect.any(String),
    });
    expect(runtime.hasActiveMSTeamsSession('teams:dm:user')).toBe(false);
  });

  test('logs when sending the Teams turn failure notice fails', async () => {
    processMock.mockResolvedValue(undefined);

    const runtime = await importRuntime();
    const req = makeRequest({ type: 'message', text: 'Hi!' });
    const res = makeResponse();

    await runtime.handleMSTeamsWebhook(req, res);

    const onTurnError = cloudAdapters[0]?.onTurnError as
      | ((
          turnContext: { sendActivity: () => Promise<void> },
          error: Error,
        ) => Promise<void>)
      | undefined;
    expect(onTurnError).toBeTypeOf('function');

    await onTurnError?.(
      {
        sendActivity: vi.fn(async () => {
          throw new Error('send failed');
        }),
      },
      new Error('turn failed'),
    );

    expect(loggerErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.any(Error),
      }),
      'Teams turn failed',
    );
    expect(loggerWarnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.any(Error),
      }),
      'Failed to send Teams turn failure notice',
    );
  });
});
