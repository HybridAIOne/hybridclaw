import fs from 'node:fs';
import path from 'node:path';
import { simpleParser } from 'mailparser';
import { expect, test, vi } from 'vitest';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

type InboundEmailBatchHandler = (
  messages: Array<{ folder: string; raw: Buffer; uid: number }>,
) => Promise<void>;

const {
  createTransportMock,
  ensurePluginManagerInitializedMock,
  reloadPluginManagerMock,
  runAgentMock,
  sentMail,
  setPluginInboundMessageDispatcherMock,
  shutdownPluginManagerMock,
  state,
} = vi.hoisted(() => {
  const state = {
    inboundHandler: null as InboundEmailBatchHandler | null,
    sentCopies: [] as Buffer[],
  };
  const sentMail: Array<Record<string, unknown>> = [];
  let sentMessageCounter = 0;

  const createTransportMock = vi.fn(() => ({
    close: vi.fn(async () => {}),
    sendMail: vi.fn(async (mail: Record<string, unknown>) => {
      sentMail.push(mail);
      sentMessageCounter += 1;
      return {
        accepted: [mail.to],
        messageId:
          typeof mail.messageId === 'string' && mail.messageId.trim()
            ? mail.messageId
            : `<sent-${sentMessageCounter}@example.com>`,
        pending: [],
        rejected: [],
      };
    }),
    verify: vi.fn(async () => {}),
  }));

  return {
    createTransportMock,
    ensurePluginManagerInitializedMock: vi.fn(async () => null),
    reloadPluginManagerMock: vi.fn(async () => null),
    runAgentMock: vi.fn(),
    sentMail,
    setPluginInboundMessageDispatcherMock: vi.fn(),
    shutdownPluginManagerMock: vi.fn(async () => {}),
    state,
  };
});

vi.mock('nodemailer', () => ({
  default: {
    createTransport: createTransportMock,
  },
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    mailbox = { path: 'Sent' };

    append = vi.fn(async (_folder: string, raw: Buffer) => {
      state.sentCopies.push(raw);
      return { destination: 'Sent', uid: 1 };
    });
    close = vi.fn(() => {});
    connect = vi.fn(async () => {});
    getMailboxLock = vi.fn(async (path: string) => ({
      path,
      release: vi.fn(),
    }));
    list = vi.fn(async () => [
      {
        flags: new Set<string>(),
        name: 'Sent',
        path: 'Sent',
        specialUse: '\\Sent',
      },
    ]);
    logout = vi.fn(async () => {});
    search = vi.fn(async () => []);
  },
}));

vi.mock('../src/channels/email/connection.ts', () => ({
  createEmailConnectionManager: vi.fn(
    (
      _config: unknown,
      _password: string,
      onNewMessages: InboundEmailBatchHandler,
    ) => {
      state.inboundHandler = onNewMessages;
      return {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
      };
    },
  ),
}));

vi.mock('../src/agent/agent.js', () => ({
  runAgent: runAgentMock,
}));

vi.mock('../src/plugins/plugin-manager.js', () => ({
  ensurePluginManagerInitialized: ensurePluginManagerInitializedMock,
  listLoadedPluginCommands: vi.fn(() => []),
  reloadPluginManager: reloadPluginManagerMock,
  setPluginInboundMessageDispatcher: setPluginInboundMessageDispatcherMock,
  shutdownPluginManager: shutdownPluginManagerMock,
}));

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-agent-email-e2e-',
  cleanup: () => {
    createTransportMock.mockClear();
    ensurePluginManagerInitializedMock.mockClear();
    reloadPluginManagerMock.mockClear();
    runAgentMock.mockReset();
    sentMail.length = 0;
    state.sentCopies.length = 0;
    setPluginInboundMessageDispatcherMock.mockClear();
    shutdownPluginManagerMock.mockClear();
    state.inboundHandler = null;
  },
});

function buildInboundEmail(): Buffer {
  return Buffer.from(
    [
      'From: Boss <boss@example.com>',
      'To: Mail Agent <agent@example.com>',
      'Subject: Runbook request',
      'Message-ID: <boss-runbook-1@example.com>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Please open the incident runbook and notify ops.',
      '',
    ].join('\r\n'),
  );
}

function findSentMail(to: string): Record<string, unknown> {
  const message = sentMail.find((mail) => mail.to === to);
  expect(message).toBeDefined();
  return message || {};
}

async function setupMailbox() {
  setupHome();

  const { updateRuntimeConfig } = await import(
    '../src/config/runtime-config.ts'
  );
  updateRuntimeConfig((draft) => {
    draft.auxiliaryModels.session_title.provider = 'disabled';
    draft.email.enabled = true;
    draft.email.address = 'agent@example.com';
    draft.email.password = 'test-password';
    draft.email.imapHost = 'imap.example.com';
    draft.email.imapPort = 993;
    draft.email.imapSecure = true;
    draft.email.smtpHost = 'smtp.example.com';
    draft.email.smtpPort = 587;
    draft.email.smtpSecure = false;
    draft.email.folders = ['INBOX'];
    draft.email.allowFrom = ['boss@example.com'];
    draft.email.pollIntervalMs = 30_000;
    draft.email.accounts = [];
  });

  const { initDatabase } = await import('../src/memory/db.ts');
  initDatabase({ quiet: true });

  const { upsertRegisteredAgent } = await import(
    '../src/agents/agent-registry.ts'
  );
  upsertRegisteredAgent({
    displayName: 'Mail Agent',
    id: 'main',
  });
}

test('a declared JSON file travels with the reply, without the private working files', async () => {
  await setupMailbox();
  const { agentWorkspaceDir } = await import('../src/infra/ipc.js');
  const { startEmailIntegration } = await import(
    '../src/channels/email/gateway.js'
  );
  const { shutdownEmail } = await import('../src/channels/email/runtime.js');
  const folder = path.join(agentWorkspaceDir('main'), 'work', 'case-1');
  const data = JSON.stringify({ company: 'Example', review_state: 'pending' });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'draft.json'), data);
  fs.writeFileSync(path.join(folder, 'source.json'), '{}');
  runAgentMock.mockResolvedValue({
    agentId: 'main',
    model: 'test-model',
    provider: 'test-provider',
    status: 'success',
    result: 'Ready for review.',
    artifacts: [
      {
        path: path.join(folder, 'draft.json'),
        filename: 'draft.json',
        mimeType: 'application/json',
      },
    ],
  });
  try {
    expect(await startEmailIntegration()).toBe(true);
    await state.inboundHandler?.([
      { folder: 'INBOX', raw: buildInboundEmail(), uid: 42 },
    ]);
  } finally {
    await shutdownEmail();
  }
  expect(sentMail).toHaveLength(1);
  expect(findSentMail('boss@example.com')).toMatchObject({
    inReplyTo: '<boss-runbook-1@example.com>',
    subject: 'Re: Runbook request',
    text: expect.stringContaining('Ready for review.'),
    attachments: [{ filename: 'draft.json', contentType: 'application/json' }],
  });
  expect(state.sentCopies).toHaveLength(1);
  const copy = await simpleParser(state.sentCopies[0]);
  expect(copy.html).not.toContain('work/case-1/');
  expect(copy.attachments).toHaveLength(1);
  expect(copy.attachments[0].content.toString()).toBe(data);
});

test('agent email flow sends mail, acts on inbound mail, and replies in-thread', async () => {
  await setupMailbox();

  runAgentMock.mockImplementation(
    async (params: { channelId?: string; sessionId: string }) => {
      const { runMessageToolAction } = await import(
        '../src/channels/message/tool-actions.js'
      );
      const toolArgs = {
        action: 'send' as const,
        channelId: 'ops@example.com',
        content: 'Please prepare the incident runbook for boss@example.com.',
        sessionId: params.sessionId,
        subject: 'Boss runbook request',
      };
      const toolResult = await runMessageToolAction(toolArgs);
      return {
        agentId: 'main',
        artifacts: [],
        model: 'test-model',
        provider: 'test-provider',
        result: 'I notified ops and will follow up here.',
        status: 'success',
        toolExecutions: [
          {
            arguments: JSON.stringify(toolArgs),
            durationMs: 1,
            name: 'message',
            result: JSON.stringify(toolResult),
          },
        ],
        toolsUsed: ['message'],
      };
    },
  );

  const { handleGatewayMessage } = await import(
    '../src/gateway/gateway-chat-service.ts'
  );
  const { createEmailRuntime, shutdownEmail } = await import(
    '../src/channels/email/runtime.js'
  );
  const runtime = createEmailRuntime();

  try {
    await runtime.initEmail(
      async (
        sessionId,
        guildId,
        channelId,
        userId,
        username,
        content,
        media,
        reply,
        context,
      ) => {
        const result = await handleGatewayMessage({
          agentId: context.agentId,
          chatbotId: 'bot-test',
          content,
          guildId,
          channelId,
          media,
          model: 'test-model',
          sessionId,
          source: 'email',
          userId,
          username,
        });
        expect(result.status).toBe('success');
        await reply(String(result.result || ''));
      },
    );

    expect(state.inboundHandler).toBeDefined();
    await state.inboundHandler?.([
      {
        folder: 'INBOX',
        raw: buildInboundEmail(),
        uid: 42,
      },
    ]);
  } finally {
    await runtime.shutdownEmail();
    await shutdownEmail();
  }

  expect(runAgentMock).toHaveBeenCalledTimes(1);
  expect(runAgentMock.mock.calls[0]?.[0]).toMatchObject({
    agentId: 'main',
    channelId: 'boss@example.com',
  });
  const agentMessages = (
    runAgentMock.mock.calls[0]?.[0] as
      | {
          messages?: Array<{ content: string }>;
        }
      | undefined
  )?.messages;
  expect(
    agentMessages?.some((message) =>
      message.content.includes('[Subject: Runbook request]'),
    ),
  ).toBe(true);
  expect(
    agentMessages?.some((message) =>
      message.content.includes(
        'Please open the incident runbook and notify ops.',
      ),
    ),
  ).toBe(true);

  const opsMail = findSentMail('ops@example.com');
  expect(opsMail).toMatchObject({
    from: {
      address: 'agent@example.com',
      name: 'Mail Agent',
    },
    subject: 'Boss runbook request',
    text: 'Please prepare the incident runbook for boss@example.com.',
  });

  const bossReply = findSentMail('boss@example.com');
  expect(bossReply).toMatchObject({
    from: 'agent@example.com',
    inReplyTo: '<boss-runbook-1@example.com>',
    references: '<boss-runbook-1@example.com>',
    subject: 'Re: Runbook request',
    text: 'I notified ops and will follow up here.',
  });
});
