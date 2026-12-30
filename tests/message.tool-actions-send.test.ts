import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { fakeWhatsAppRegistration } from './helpers/fake-channel-transport.js';
import { useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hybridclaw-agent-workspace-');

async function importFreshMessageToolActions(
  a2aLocalMode = false,
  channelsRunning = true,
  whatsappPluginLoaded = true,
) {
  vi.resetModules();

  const readEmailMailbox = vi.fn(async (params: Record<string, unknown>) => {
    if (params.folder === 'INBOX' && params.uid === 44) {
      return {
        kind: 'message',
        accountAddress: 'bot@example.com',
        agentId: params.agentId || 'main',
        folder: 'INBOX',
        uid: 44,
        snapshot: {
          message: {
            folder: 'INBOX',
            uid: 44,
            messageId: '<msg-44@example.com>',
            subject: 'Invoice due',
            fromAddress: 'billing@example.com',
            fromName: 'Billing',
            preview: 'Invoice due Friday',
            receivedAt: '2026-03-14T09:00:00.000Z',
            seen: false,
            flagged: false,
            answered: false,
            hasAttachments: true,
            to: [{ name: null, address: 'bot@example.com' }],
            cc: [],
            bcc: [],
            replyTo: [],
            text: 'Invoice due Friday.',
            attachments: [
              {
                filename: 'invoice.pdf',
                contentType: 'application/pdf',
                size: 1234,
              },
            ],
            metadata: null,
          },
          thread: [],
        },
      };
    }
    return {
      kind: 'search',
      accountAddress: 'bot@example.com',
      agentId: params.agentId || 'main',
      snapshot: {
        address: 'bot@example.com',
        query: String(params.query || '').trim() || null,
        folders: params.folders || ['INBOX', 'Sent'],
        limit: params.limit || 20,
        messages: [
          {
            folder: 'INBOX',
            uid: 44,
            messageId: '<msg-44@example.com>',
            subject: 'Invoice due',
            fromAddress: 'billing@example.com',
            fromName: 'Billing',
            preview: 'Invoice due Friday',
            receivedAt: '2026-03-14T09:00:00.000Z',
            seen: false,
            flagged: false,
            answered: false,
            hasAttachments: true,
            to: [{ name: null, address: 'bot@example.com' }],
            cc: [],
            bcc: [],
            replyTo: [],
            text: 'Invoice due Friday.',
            attachments: [
              {
                filename: 'invoice.pdf',
                contentType: 'application/pdf',
                size: 1234,
              },
            ],
            metadata: null,
          },
        ],
      },
    };
  });
  const sendEmailAttachmentTo = vi.fn(async () => 'agent@example.com');
  const sendToEmail = vi.fn(async () => 'agent@example.com');
  const sendToSignalChat = vi.fn(async () => {});
  const sendToSlackWebhookTarget = vi.fn(async () => {});
  const sendToDiscordWebhookTarget = vi.fn(async () => {});
  const sendToThreemaChat = vi.fn(async () => {});
  const sendTelegramMediaToChat = vi.fn(async () => {});
  const sendToTelegramChat = vi.fn(async () => {});
  const hasActiveMSTeamsSession = vi.fn(
    (sessionId: string) => sessionId === 'teams:dm:user-aad-id',
  );
  const slackSessionId = 'agent:main:channel:slack:chat:dm:peer:u1234567890';
  const getRecentMessages = vi.fn((sessionId: string, _limit?: number) =>
    sessionId === 'email:ops@example.com'
      ? [
          {
            id: 101,
            session_id: sessionId,
            user_id: 'ops@example.com',
            username: 'Ops',
            role: 'user',
            content: 'Can you confirm the deploy status?',
            created_at: '2026-03-13 18:00:00',
          },
          {
            id: 102,
            session_id: sessionId,
            user_id: 'assistant',
            username: null,
            role: 'assistant',
            content: 'Deployment completed successfully.',
            created_at: '2026-03-13 18:01:00',
          },
        ]
      : sessionId === 'email:peer@example.com'
        ? [
            {
              id: 201,
              session_id: sessionId,
              user_id: 'peer@example.com',
              username: 'Peer',
              role: 'user',
              content: 'Checking in.',
              created_at: '2026-03-13 19:00:00',
            },
          ]
        : sessionId === slackSessionId
          ? [
              {
                id: 401,
                session_id: sessionId,
                user_id: 'U1234567890',
                username: 'Alice',
                role: 'user',
                content: 'Slack hello',
                created_at: '2026-03-13 20:00:00',
              },
              {
                id: 402,
                session_id: sessionId,
                user_id: 'assistant',
                username: null,
                role: 'assistant',
                content: 'Slack reply',
                created_at: '2026-03-13 20:01:00',
              },
            ]
          : [],
  );
  const getMemoryValue = vi.fn((sessionId: string, key: string) =>
    sessionId === 'teams:dm:user-aad-id' &&
    key === 'msteams:conversation-reference'
      ? {
          reference: {
            user: {
              id: 'user-aad-id',
              name: 'Dr. Benedikt Koehler',
            },
          },
        }
      : null,
  );
  const getWhatsAppAuthStatus = vi.fn(async () => ({ linked: true }));
  const sendToWhatsAppChat = vi.fn(async () => {});
  const sendWhatsAppMediaToChat = vi.fn(async () => {});
  const sendToActiveMSTeamsSession = vi.fn(async () => ({
    attachmentCount: 1,
    channelId: 'a:teams-current-conversation',
  }));
  const hasActiveSlackSession = vi.fn(
    (sessionId: string) => sessionId === slackSessionId,
  );
  const sendToActiveSlackSession = vi.fn(async () => ({
    attachmentCount: 0,
    channelId: 'slack:D1234567890',
  }));
  const runDiscordToolAction = vi.fn(async () => ({
    ok: true,
    action: 'send',
    channelId: '123456789012345678',
    transport: 'discord',
  }));
  const enqueueProactiveMessage = vi.fn(() => ({ queued: 1, dropped: 0 }));
  let currentTeamsChannelId = 'a:teams-current-conversation';
  let knownTeamsSessions: Array<{
    id: string;
    guild_id: string | null;
    channel_id: string;
    last_active: string;
    created_at: string;
  }> = [
    {
      id: 'teams:dm:user-aad-id',
      guild_id: null,
      channel_id: currentTeamsChannelId,
      last_active: '2026-03-13T19:00:00.000Z',
      created_at: '2026-03-13T18:00:00.000Z',
    },
  ];
  const knownSlackSessions = [
    {
      id: slackSessionId,
      guild_id: 'T1234567890',
      channel_id: 'slack:D1234567890',
      last_active: '2026-03-13T20:00:00.000Z',
      created_at: '2026-03-13T19:00:00.000Z',
    },
  ];
  const getAllSessions = vi.fn(() => [
    ...knownTeamsSessions,
    ...knownSlackSessions,
  ]);
  const getSessionById = vi.fn((sessionId: string) => {
    if (sessionId === 'wa:test') {
      return { id: sessionId, channel_id: '491234567890@s.whatsapp.net' };
    }
    if (sessionId === 'email:ops@example.com') {
      return { id: sessionId, channel_id: 'ops@example.com' };
    }
    if (sessionId === 'email:peer@example.com') {
      return { id: sessionId, channel_id: 'peer@example.com' };
    }
    if (sessionId === 'assist-session') {
      return {
        id: sessionId,
        channel_id: 'web',
        agent_id: 'assist',
      };
    }
    return (
      knownTeamsSessions.find((session) => session.id === sessionId) ||
      knownSlackSessions.find((session) => session.id === sessionId) ||
      null
    );
  });
  const resolveAgentForRequest = vi.fn(
    (params?: { session?: { agent_id?: string | null } | null }) => ({
      agentId: params?.session?.agent_id || 'main',
    }),
  );
  const getAgentById = vi.fn((agentId: string) =>
    agentId === 'assist'
      ? { id: 'assist', displayName: 'assist' }
      : { id: agentId, name: agentId === 'main' ? 'Main Agent' : agentId },
  );
  const workspaceDir = makeTempDir();
  for (const file of [
    'notes/image.png',
    'notes/report.pdf',
    '.browser-artifacts/hybridclaw-homepage.png',
  ]) {
    fs.mkdirSync(path.dirname(path.join(workspaceDir, file)), {
      recursive: true,
    });
    fs.writeFileSync(path.join(workspaceDir, file), 'file');
  }
  const agentWorkspaceDir = vi.fn(() => workspaceDir);

  vi.doMock('../src/channels/plugin-channel/host.js', () => ({
    createChannelTransportHost: () => ({}),
  }));
  vi.doMock('../src/channels/email/runtime.js', () => ({
    readEmailMailbox,
    sendEmailAttachmentTo,
    sendToEmail,
  }));
  vi.doMock('../src/channels/signal/runtime.js', () => ({
    sendToSignalChat,
  }));
  vi.doMock('../src/channels/threema/runtime.js', () => ({
    sendToThreemaChat,
  }));
  vi.doMock('../src/channels/telegram/runtime.js', () => ({
    sendTelegramMediaToChat,
    sendToTelegramChat,
  }));
  vi.doMock('../src/channels/msteams/runtime.js', () => ({
    hasActiveMSTeamsSession,
    sendToActiveMSTeamsSession,
  }));
  vi.doMock('../src/channels/slack/runtime.js', () => ({
    hasActiveSlackSession,
    sendToActiveSlackSession,
  }));
  vi.doMock('../src/channels/slack-webhook/runtime.js', () => ({
    sendToSlackWebhookTarget,
  }));
  vi.doMock('../src/channels/discord-webhook/runtime.js', () => ({
    sendToDiscordWebhookTarget,
  }));
  vi.doMock('../src/channels/discord/runtime.js', () => ({
    runDiscordToolAction,
  }));
  vi.doMock('../src/memory/db.js', () => ({
    getAllSessions,
    getMemoryValue,
    enqueueProactiveMessage,
    getRecentMessages,
    getSessionById,
  }));
  vi.doMock('../src/agents/agent-registry.js', () => ({
    getAgentById,
    resolveAgentForRequest,
  }));
  vi.doMock('../src/infra/ipc.js', () => ({
    agentWorkspaceDir,
  }));
  vi.doMock('../src/a2a/local-mode.js', () => ({
    isA2ALocalModeEnabled: () => a2aLocalMode,
  }));

  const module = await import('../src/channels/message/tool-actions.js');
  if (whatsappPluginLoaded) {
    (
      await import('../src/channels/channel-transport.js')
    ).registerChannelTransport({
      ...fakeWhatsAppRegistration({
        init: async () => {},
        shutdown: async () => {},
        sendText: sendToWhatsAppChat,
        sendMedia: sendWhatsAppMediaToChat,
      }),
      getAuthStatus: getWhatsAppAuthStatus,
      describeSend: ({ target, auth }) => {
        const recipient = '+' + target.split('@')[0];
        const sentFrom =
          typeof auth.jid === 'string'
            ? '+' + auth.jid.split(/[:@]/)[0]
            : 'the linked WhatsApp account';
        return {
          recipient,
          sentFrom,
          ...(sentFrom === recipient
            ? { note: 'fixture self-chat advisory' }
            : {}),
        };
      },
    });
  }
  const loaders = await import('../src/channels/channel-runtime-loaders.js');
  if (channelsRunning) {
    await loaders.discordRuntimeLoader.load();
    await loaders.slackRuntimeLoader.load();
  }
  return {
    ...module,
    agentWorkspaceDir,
    loaders,
    sendEmailAttachmentTo,
    sendToEmail,
    readEmailMailbox,
    getAgentById,
    resolveAgentForRequest,
    sendToSignalChat,
    sendToSlackWebhookTarget,
    sendToDiscordWebhookTarget,
    sendToThreemaChat,
    sendTelegramMediaToChat,
    sendToTelegramChat,
    getRecentMessages,
    getWhatsAppAuthStatus,
    sendToWhatsAppChat,
    sendWhatsAppMediaToChat,
    hasActiveMSTeamsSession,
    sendToActiveMSTeamsSession,
    hasActiveSlackSession,
    sendToActiveSlackSession,
    slackSessionId,
    runDiscordToolAction,
    enqueueProactiveMessage,
    getAllSessions,
    getMemoryValue,
    setCurrentTeamsChannelId: (channelId: string) => {
      currentTeamsChannelId = channelId;
      knownTeamsSessions = knownTeamsSessions.map((session) =>
        session.id === 'teams:dm:user-aad-id'
          ? { ...session, channel_id: channelId }
          : session,
      );
    },
    setKnownTeamsSessions: (
      sessions: Array<{
        id: string;
        guild_id: string | null;
        channel_id: string;
        last_active: string;
        created_at: string;
      }>,
    ) => {
      knownTeamsSessions = sessions;
    },
  };
}

test('A2A local mode blocks external message channels but preserves local TUI delivery', async () => {
  const state = await importFreshMessageToolActions(true);

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'telegram:123456789',
      content: 'blocked',
    }),
  ).rejects.toThrow('disabled while A2A local mode is enabled');
  expect(state.sendToTelegramChat).not.toHaveBeenCalled();

  const local = await state.runMessageToolAction({
    action: 'send',
    channelId: 'tui',
    content: 'local only',
  });
  expect(local).toMatchObject({ transport: 'local', queued: 1 });
});

test('send action routes WhatsApp jid targets through WhatsApp transport', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: '491234567890@s.whatsapp.net',
    content: 'hello whatsapp',
  });

  expect(state.sendToWhatsAppChat).toHaveBeenCalledWith(
    '491234567890@s.whatsapp.net',
    'hello whatsapp',
  );
  expect(state.sendToEmail).not.toHaveBeenCalled();
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: '491234567890@s.whatsapp.net',
    transport: 'whatsapp',
  });
});

test('send action normalizes WhatsApp phone numbers before delivery', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'whatsapp:+49 123 456 7890',
    content: 'hello phone',
  });

  expect(state.sendToWhatsAppChat).toHaveBeenCalledWith(
    '491234567890@s.whatsapp.net',
    'hello phone',
  );
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: '491234567890@s.whatsapp.net',
    transport: 'whatsapp',
  });
});

test.each([
  '+491701234567',
  'whatsapp:+491701234567',
  'whatsapp:+49 170 1234567',
  '491701234567@s.whatsapp.net',
])(
  'send action keeps WhatsApp target %s on WhatsApp when its plugin is absent',
  async (channelId) => {
    const state = await importFreshMessageToolActions(false, true, false);

    await expect(
      state.runMessageToolAction({
        action: 'send',
        channelId,
        content: 'meant for WhatsApp',
      }),
    ).rejects.toThrow(
      'WhatsApp transport plugin is not installed. Install it with: hybridclaw plugin install',
    );
    expect(state.sendToSignalChat).not.toHaveBeenCalled();
    expect(state.sendToWhatsAppChat).not.toHaveBeenCalled();
  },
);

test('send action routes Telegram targets through Telegram transport', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'telegram:-1001234567890:topic:42',
    content: 'hello telegram',
  });

  expect(state.sendToTelegramChat).toHaveBeenCalledWith(
    'telegram:-1001234567890:topic:42',
    'hello telegram',
  );
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'telegram:-1001234567890:topic:42',
    transport: 'telegram',
  });
});

test('send action routes Slack webhook targets through outbound webhook transport', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'slack_webhook:ops',
    content: 'hello slack webhook',
  });

  expect(state.sendToSlackWebhookTarget).toHaveBeenCalledWith(
    'slack_webhook:ops',
    'hello slack webhook',
  );
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'slack_webhook:ops',
    transport: 'slack_webhook',
  });
});

test('send action routes Discord webhook targets through outbound webhook transport', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'discord_webhook:ops',
    content: 'hello discord webhook',
  });

  expect(state.sendToDiscordWebhookTarget).toHaveBeenCalledWith(
    'discord_webhook:ops',
    'hello discord webhook',
  );
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'discord_webhook:ops',
    transport: 'discord_webhook',
  });
});

test('read action rejects Slack webhook targets with an outbound-only error', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'read',
      channelId: 'slack_webhook:ops',
    }),
  ).rejects.toThrow('Slack webhook only supports outbound send actions.');
  expect(state.sendToSlackWebhookTarget).not.toHaveBeenCalled();
});

test('read action rejects Discord webhook targets with an outbound-only error', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'read',
      channelId: 'discord_webhook:ops',
    }),
  ).rejects.toThrow('Discord webhook only supports outbound send actions.');
  expect(state.sendToDiscordWebhookTarget).not.toHaveBeenCalled();
});

test('reaction and thread actions reject Discord webhook targets as outbound-only', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'react',
      channelId: 'discord_webhook:ops',
      messageId: '123',
      emoji: ':eyes:',
    }),
  ).rejects.toThrow('Discord webhook only supports outbound send actions.');
  await expect(
    state.runMessageToolAction({
      action: 'thread-create',
      channelId: 'discord_webhook:ops',
      messageId: '123',
      name: 'incident',
    }),
  ).rejects.toThrow('Discord webhook only supports outbound send actions.');
  expect(state.sendToDiscordWebhookTarget).not.toHaveBeenCalled();
});

test('send action rejects Discord webhook files and components explicitly', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'discord_webhook:ops',
      content: 'see attached',
      filePath: '/discord-media-cache/example.png',
    }),
  ).rejects.toThrow('filePath is not supported for Discord webhook sends.');
  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'discord_webhook:ops',
      content: 'choose one',
      components: [{ type: 1 }],
    }),
  ).rejects.toThrow('components are not supported for Discord webhook sends.');
  expect(state.sendToDiscordWebhookTarget).not.toHaveBeenCalled();
});

test('send action rejects telegram-prefixed usernames for Telegram sends', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'telegram:@benkoehler',
      content: 'hello telegram username',
    }),
  ).rejects.toThrow(
    'Telegram send targets must use `telegram:<numericChatId>` or `telegram:<numericChatId>:topic:<topicId>`. The `tg:` alias is also accepted and will be normalized to `telegram:`.',
  );
  expect(state.sendToTelegramChat).not.toHaveBeenCalled();
  expect(state.sendToEmail).not.toHaveBeenCalled();
});

test('send action routes Telegram uploads through Telegram media delivery', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    sessionId: 'wa:test',
    channelId: 'telegram:123456789',
    content: 'caption',
    filePath: 'notes/image.png',
  });

  expect(state.sendTelegramMediaToChat).toHaveBeenCalledWith({
    target: 'telegram:123456789',
    filePath: path.join(state.agentWorkspaceDir(), 'notes/image.png'),
    caption: 'caption',
  });
  expect(state.sendToTelegramChat).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'telegram:123456789',
    transport: 'telegram',
    attachmentCount: 1,
  });
});

test('send action routes WhatsApp uploads through WhatsApp media delivery', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    sessionId: 'wa:test',
    channelId: '491234567890@s.whatsapp.net',
    content: 'caption',
    filePath: 'notes/image.png',
  });

  expect(state.sendWhatsAppMediaToChat).toHaveBeenCalledWith({
    jid: '491234567890@s.whatsapp.net',
    filePath: path.join(state.agentWorkspaceDir(), 'notes/image.png'),
    caption: 'caption',
  });
  expect(state.sendToWhatsAppChat).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: '491234567890@s.whatsapp.net',
    transport: 'whatsapp',
    attachmentCount: 1,
  });
});

test('send action routes Signal targets through Signal transport', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'signal:+491703330161',
    content: 'hello signal',
  });

  expect(state.sendToSignalChat).toHaveBeenCalledWith(
    'signal:+491703330161',
    'hello signal',
  );
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'signal:+491703330161',
    transport: 'signal',
  });
});

test('send action rejects invalid Signal targets before Discord lookup', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'signal:not-a-recipient',
      content: 'hello signal',
    }),
  ).rejects.toThrow(
    'Signal send targets must use `signal:<phone>`, `signal:<uuid>`, or `signal:group:<groupId>`.',
  );
  expect(state.sendToSignalChat).not.toHaveBeenCalled();
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
});

test('send action rejects Signal attachments explicitly', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'signal:+491703330161',
      content: 'see attached',
      filePath: '/discord-media-cache/example.png',
    }),
  ).rejects.toThrow('filePath is not supported for Signal sends.');
  expect(state.sendToSignalChat).not.toHaveBeenCalled();
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
});

test('send action routes Threema targets through Threema transport', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'threema:ABCDEFGH',
    content: 'hello threema',
  });

  expect(state.sendToThreemaChat).toHaveBeenCalledWith(
    'threema:ABCDEFGH',
    'hello threema',
  );
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'threema:ABCDEFGH',
    transport: 'threema',
  });
});

test('send action normalizes Threema phone targets before delivery', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'threema:phone:+41 79 123 45 67',
    content: 'hello threema phone',
  });

  expect(state.sendToThreemaChat).toHaveBeenCalledWith(
    'threema:phone:41791234567',
    'hello threema phone',
  );
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'threema:phone:41791234567',
    transport: 'threema',
  });
});

test('send action rejects invalid Threema targets before Discord lookup', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'threema:not-a-recipient',
      content: 'hello threema',
    }),
  ).rejects.toThrow(
    'Threema send targets must use `threema:<id>`, `threema:phone:<number>`, or `threema:email:<address>`.',
  );
  expect(state.sendToThreemaChat).not.toHaveBeenCalled();
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
});

test('send action rejects Threema attachments explicitly', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'threema:ABCDEFGH',
      content: 'see attached',
      filePath: '/discord-media-cache/example.png',
    }),
  ).rejects.toThrow('filePath is not supported for Threema sends.');
  expect(state.sendToThreemaChat).not.toHaveBeenCalled();
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
});

test('send action requires text content for Threema targets', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'threema:ABCDEFGH',
    }),
  ).rejects.toThrow('content is required for Threema sends.');
  expect(state.sendToThreemaChat).not.toHaveBeenCalled();
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
});

test('send action queues local targets like tui', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'tui',
    content: 'hello local',
  });

  expect(state.enqueueProactiveMessage).toHaveBeenCalledWith(
    'tui',
    'hello local',
    'message-tool',
    100,
  );
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'tui',
    transport: 'local',
    note: 'Queued local delivery.',
  });
});

test.each(['teams:conversation', 'web'])(
  'send action never queues %s around channel send rules',
  async (channelId) => {
    const state = await importFreshMessageToolActions();

    await expect(
      state.runMessageToolAction({ action: 'send', channelId, content: 'hi' }),
    ).rejects.toThrow();
    expect(state.enqueueProactiveMessage).not.toHaveBeenCalled();
  },
);

test('send action rejects unknown targets instead of defaulting to Discord', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'signal +491703330161',
      content: 'hello unclear target',
    }),
  ).rejects.toThrow('No message channel matched the request');
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
});

test('send action requires Discord channel names to include guild context', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: '#dev',
      content: 'hello discord',
    }),
  ).rejects.toThrow('No message channel matched the request');
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
});

test('send action delegates explicit Discord channel names with guild context', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: '#dev',
    guildId: '1412305846125203539',
    content: 'hello discord',
  });

  expect(state.runDiscordToolAction).toHaveBeenCalledWith({
    action: 'send',
    channelId: '#dev',
    guildId: '1412305846125203539',
    content: 'hello discord',
  });
  expect(result).toMatchObject({
    ok: true,
    transport: 'discord',
  });
});

test('send action routes email targets through email transport', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'ops@example.com',
    content: '[Subject: Deploy complete]\n\nDeployment is complete.',
    from: 'agent@example.com',
    subject: 'Quarterly update',
    cc: ['finance@example.com'],
    bcc: ['audit@example.com'],
    inReplyTo: '<msg-1@example.com>',
    references: ['<ref-1@example.com>', '<msg-1@example.com>'],
  });

  expect(state.sendToEmail).toHaveBeenCalledWith(
    'ops@example.com',
    '[Subject: Deploy complete]\n\nDeployment is complete.',
    {
      expectedFrom: 'agent@example.com',
      subject: 'Quarterly update',
      cc: ['finance@example.com'],
      bcc: ['audit@example.com'],
      inReplyTo: '<msg-1@example.com>',
      references: ['<ref-1@example.com>', '<msg-1@example.com>'],
    },
  );
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'ops@example.com',
    transport: 'email',
    from: 'agent@example.com',
    subject: 'Quarterly update',
    cc: ['finance@example.com'],
    bcc: ['audit@example.com'],
    inReplyTo: '<msg-1@example.com>',
    references: ['<ref-1@example.com>', '<msg-1@example.com>'],
  });
});

test('send action uses active agent name as email sender display name', async () => {
  const state = await importFreshMessageToolActions();

  await state.runMessageToolAction({
    action: 'send',
    sessionId: 'assist-session',
    channelId: 'ops@example.com',
    content: '[Subject: Hello]\n\nI just hatched.',
  });

  expect(state.resolveAgentForRequest).toHaveBeenCalledWith({
    session: expect.objectContaining({ agent_id: 'assist' }),
  });
  expect(state.getAgentById).toHaveBeenCalledWith('assist');
  expect(state.sendToEmail).toHaveBeenCalledWith(
    'ops@example.com',
    '[Subject: Hello]\n\nI just hatched.',
    { agentId: 'assist', fromName: 'assist' },
  );
});

test('send action routes email attachments through email delivery', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    sessionId: 'wa:test',
    channelId: 'email:ops@example.com',
    content: 'attached report',
    filePath: 'notes/report.pdf',
    subject: 'Quarterly update',
    cc: ['finance@example.com'],
    bcc: ['audit@example.com'],
    inReplyTo: '<msg-1@example.com>',
    references: ['<ref-1@example.com>', '<msg-1@example.com>'],
  });

  expect(state.sendEmailAttachmentTo).toHaveBeenCalledWith({
    to: 'ops@example.com',
    filePath: path.join(state.agentWorkspaceDir(), 'notes/report.pdf'),
    body: 'attached report',
    subject: 'Quarterly update',
    cc: ['finance@example.com'],
    bcc: ['audit@example.com'],
    inReplyTo: '<msg-1@example.com>',
    references: ['<ref-1@example.com>', '<msg-1@example.com>'],
    agentId: 'main',
    fromName: 'Main Agent',
  });
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'ops@example.com',
    transport: 'email',
    from: 'agent@example.com',
    attachmentCount: 1,
    subject: 'Quarterly update',
    cc: ['finance@example.com'],
    bcc: ['audit@example.com'],
    inReplyTo: '<msg-1@example.com>',
    references: ['<ref-1@example.com>', '<msg-1@example.com>'],
  });
});

test('send action routes current Teams conversation uploads through Teams delivery', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    sessionId: 'teams:dm:user-aad-id',
    channelId: 'a:teams-current-conversation',
    content: 'attached screenshot',
    filePath: '.browser-artifacts/hybridclaw-homepage.png',
  });

  expect(state.sendToActiveMSTeamsSession).toHaveBeenCalledWith({
    sessionId: 'teams:dm:user-aad-id',
    text: 'attached screenshot',
    filePath: path.join(
      state.agentWorkspaceDir(),
      '.browser-artifacts/hybridclaw-homepage.png',
    ),
  });
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'a:teams-current-conversation',
    transport: 'msteams',
    attachmentCount: 1,
  });
});

test('send action prefers the active Teams conversation over accidental WhatsApp phone parsing', async () => {
  const state = await importFreshMessageToolActions();
  const teamsConversationId =
    'a:1kGkJSPQvo_Q8xlDCzSNM_Av-YwKUmk_rC9W5qj4EYjwWwuHiWR3XkIhfrUyZAAtw_OPfViF3CNzCdwcIhY2kaIzAvzM6S8to7TUFJa43RrWMboiazAcgSphCU1PBn2VP';
  state.setCurrentTeamsChannelId(teamsConversationId);
  state.sendToActiveMSTeamsSession.mockResolvedValue({
    attachmentCount: 1,
    channelId: teamsConversationId,
  });

  const result = await state.runMessageToolAction({
    action: 'send',
    sessionId: 'teams:dm:user-aad-id',
    channelId: teamsConversationId,
    filePath: '.browser-artifacts/hybridclaw-homepage.png',
  });

  expect(state.sendToActiveMSTeamsSession).toHaveBeenCalledWith({
    sessionId: 'teams:dm:user-aad-id',
    text: '',
    filePath: path.join(
      state.agentWorkspaceDir(),
      '.browser-artifacts/hybridclaw-homepage.png',
    ),
  });
  expect(state.sendWhatsAppMediaToChat).not.toHaveBeenCalled();
  expect(state.sendToWhatsAppChat).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: teamsConversationId,
    transport: 'msteams',
    attachmentCount: 1,
  });
});

test('send action resolves canonical msteams session keys for current Teams uploads', async () => {
  const state = await importFreshMessageToolActions();
  const canonicalSessionId =
    'agent:main:channel:msteams:chat:dm:peer:user-aad-id';
  state.setKnownTeamsSessions([
    {
      id: canonicalSessionId,
      guild_id: null,
      channel_id: 'a:teams-current-conversation',
      last_active: '2026-03-13T19:00:00.000Z',
      created_at: '2026-03-13T18:00:00.000Z',
    },
  ]);

  const result = await state.runMessageToolAction({
    action: 'send',
    sessionId: canonicalSessionId,
    channelId: 'a:teams-current-conversation',
    content: 'attached pdf',
    filePath: '.browser-artifacts/hybridclaw-homepage.png',
  });

  expect(state.sendToActiveMSTeamsSession).toHaveBeenCalledWith({
    sessionId: canonicalSessionId,
    text: 'attached pdf',
    filePath: path.join(
      state.agentWorkspaceDir(),
      '.browser-artifacts/hybridclaw-homepage.png',
    ),
  });
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    channelId: 'a:teams-current-conversation',
    transport: 'msteams',
    attachmentCount: 1,
  });
});

test('send action targets the current Teams chat via msteams:current with a canonical session key', async () => {
  const state = await importFreshMessageToolActions();
  const canonicalSessionId =
    'agent:main:channel:msteams:chat:dm:peer:user-aad-id';
  state.setKnownTeamsSessions([
    {
      id: canonicalSessionId,
      guild_id: null,
      channel_id: 'a:teams-current-conversation',
      last_active: '2026-03-13T19:00:00.000Z',
      created_at: '2026-03-13T18:00:00.000Z',
    },
  ]);

  const result = await state.runMessageToolAction({
    action: 'send',
    sessionId: canonicalSessionId,
    channelId: 'msteams:current',
    content: 'hello current teams chat',
  });

  expect(state.sendToActiveMSTeamsSession).toHaveBeenCalledWith({
    sessionId: canonicalSessionId,
    text: 'hello current teams chat',
    filePath: null,
  });
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    transport: 'msteams',
  });
});

test('channel-info reports DM state for canonical msteams session keys', async () => {
  const state = await importFreshMessageToolActions();
  const canonicalSessionId =
    'agent:main:channel:msteams:chat:dm:peer:user-aad-id';
  state.setKnownTeamsSessions([
    {
      id: canonicalSessionId,
      guild_id: null,
      channel_id: 'a:teams-current-conversation',
      last_active: '2026-03-13T19:00:00.000Z',
      created_at: '2026-03-13T18:00:00.000Z',
    },
  ]);

  const result = await state.runMessageToolAction({
    action: 'channel-info',
    sessionId: canonicalSessionId,
    channelId: 'msteams:current',
  });

  expect(result).toMatchObject({
    ok: true,
    action: 'channel-info',
    transport: 'msteams',
    channel: {
      id: 'a:teams-current-conversation',
      sessionId: canonicalSessionId,
      isDm: true,
    },
  });
});

test('read action routes explicit email targets through stored email history', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'read',
    channelId: 'email:ops@example.com',
    limit: 10,
  });

  expect(state.getRecentMessages).toHaveBeenCalledWith(
    'email:ops@example.com',
    10,
  );
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'read',
    channelId: 'ops@example.com',
    sessionId: 'email:ops@example.com',
    transport: 'email',
    count: 2,
  });
  expect(result.messages).toEqual([
    expect.objectContaining({
      id: 101,
      role: 'user',
      author: expect.objectContaining({
        address: 'ops@example.com',
        assistant: false,
      }),
    }),
    expect.objectContaining({
      id: 102,
      role: 'assistant',
      author: expect.objectContaining({
        address: null,
        assistant: true,
      }),
    }),
  ]);
});

test('read action uses current email session when channelId is omitted', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'read',
    sessionId: 'email:peer@example.com',
    limit: 5,
  });

  expect(state.getRecentMessages).toHaveBeenCalledWith(
    'email:peer@example.com',
    5,
  );
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'read',
    channelId: 'peer@example.com',
    sessionId: 'email:peer@example.com',
    transport: 'email',
    count: 1,
  });
});

test('read action searches live email mailbox when no channel target is provided', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'read',
    sessionId: 'assist-session',
    query: 'invoice',
    limit: 7,
    unreadOnly: true,
  });

  expect(state.readEmailMailbox).toHaveBeenCalledWith(
    expect.objectContaining({
      agentId: 'assist',
      query: 'invoice',
      limit: 7,
      unreadOnly: true,
    }),
  );
  expect(state.getRecentMessages).not.toHaveBeenCalled();
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'read',
    channelId: 'email:mailbox',
    scope: 'mailbox-search',
    transport: 'email',
    accountAddress: 'bot@example.com',
    agentId: 'assist',
    count: 1,
  });
  expect(result.messages).toEqual([
    expect.objectContaining({
      id: 'INBOX:44',
      subject: 'Invoice due',
      from: expect.objectContaining({ address: 'billing@example.com' }),
      text: 'Invoice due Friday.',
    }),
  ]);
});

test('read action searches explicit live email mailbox folders', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'read',
    channelId: 'email:INBOX',
    from: 'billing@example.com',
    since: '2026-03-01',
    limit: 5,
  });

  expect(state.readEmailMailbox).toHaveBeenCalledWith(
    expect.objectContaining({
      folder: 'INBOX',
      folders: ['INBOX'],
      from: 'billing@example.com',
      since: '2026-03-01',
      limit: 5,
    }),
  );
  expect(result).toMatchObject({
    scope: 'mailbox-search',
    channelId: 'email:INBOX',
    count: 1,
  });
});

test('read action fetches a live email mailbox message by folder and uid', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'read',
    channelId: 'email:mailbox',
    folder: 'INBOX',
    uid: 44,
  });

  expect(state.readEmailMailbox).toHaveBeenCalledWith(
    expect.objectContaining({
      folder: 'INBOX',
      folders: ['INBOX'],
      uid: 44,
    }),
  );
  expect(result).toMatchObject({
    scope: 'mailbox-message',
    folder: 'INBOX',
    uid: 44,
    message: expect.objectContaining({
      id: 'INBOX:44',
      subject: 'Invoice due',
    }),
  });
});

test('read action routes current Teams sessions through stored Teams history', async () => {
  const state = await importFreshMessageToolActions();

  state.getRecentMessages.mockImplementationOnce((sessionId: string) =>
    sessionId === 'teams:dm:user-aad-id'
      ? [
          {
            id: 301,
            session_id: sessionId,
            user_id: 'user-aad-id',
            username: 'Dr. Benedikt Koehler',
            role: 'user',
            content: 'What did I send earlier?',
            created_at: '2026-03-13 20:00:00',
          },
        ]
      : [],
  );

  const result = await state.runMessageToolAction({
    action: 'read',
    sessionId: 'teams:dm:user-aad-id',
    limit: 5,
  });

  expect(state.getRecentMessages).toHaveBeenCalledWith(
    'teams:dm:user-aad-id',
    5,
  );
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'read',
    sessionId: 'teams:dm:user-aad-id',
    channelId: 'a:teams-current-conversation',
    transport: 'msteams',
    count: 1,
  });
});

test('channel-info action returns Teams session metadata for the current chat', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'channel-info',
    sessionId: 'teams:dm:user-aad-id',
  });

  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'channel-info',
    transport: 'msteams',
    channel: expect.objectContaining({
      id: 'a:teams-current-conversation',
      sessionId: 'teams:dm:user-aad-id',
      isDm: true,
      active: true,
      proactiveAvailable: true,
    }),
  });
});

test('member-info action resolves the current Teams DM peer from stored reference data', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'member-info',
    sessionId: 'teams:dm:user-aad-id',
  });

  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'member-info',
    transport: 'msteams',
    userId: 'user-aad-id',
    member: expect.objectContaining({
      id: 'user-aad-id',
      displayName: 'Dr. Benedikt Koehler',
    }),
  });
});

test('send action routes the current Slack session through Slack delivery', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    sessionId: state.slackSessionId,
    content: 'hello slack',
  });

  expect(state.sendToActiveSlackSession).toHaveBeenCalledWith({
    sessionId: state.slackSessionId,
    text: 'hello slack',
    filePath: null,
    filename: undefined,
    caption: null,
  });
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    sessionId: state.slackSessionId,
    channelId: 'slack:D1234567890',
    transport: 'slack',
  });
});

test('read action routes current Slack sessions through stored Slack history', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'read',
    sessionId: state.slackSessionId,
    limit: 5,
  });

  expect(state.getRecentMessages).toHaveBeenCalledWith(state.slackSessionId, 5);
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'read',
    sessionId: state.slackSessionId,
    channelId: 'slack:D1234567890',
    transport: 'slack',
    count: 2,
  });
});

test('channel-info action returns Slack session metadata for the current chat', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'channel-info',
    sessionId: state.slackSessionId,
  });

  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'channel-info',
    transport: 'slack',
    channel: expect.objectContaining({
      id: 'slack:D1234567890',
      sessionId: state.slackSessionId,
      teamId: 'T1234567890',
      isDm: true,
      threadTs: null,
      active: true,
    }),
  });
});

test('member-info action resolves the current Slack DM peer from stored history', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'member-info',
    sessionId: state.slackSessionId,
  });

  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'member-info',
    transport: 'slack',
    userId: 'U1234567890',
    member: expect.objectContaining({
      id: 'U1234567890',
      displayName: 'Alice',
      handle: '@Alice',
    }),
  });
});

test('send action can target a known Teams conversation by explicit conversation id', async () => {
  const state = await importFreshMessageToolActions();
  state.hasActiveMSTeamsSession.mockReturnValue(false);

  const result = await state.runMessageToolAction({
    action: 'send',
    sessionId: 'teams:dm:user-aad-id',
    channelId: 'a:teams-current-conversation',
    content: 'hello known teams chat',
  });

  expect(state.sendToActiveMSTeamsSession).toHaveBeenCalledWith({
    sessionId: 'teams:dm:user-aad-id',
    text: 'hello known teams chat',
    filePath: null,
  });
  expect(state.runDiscordToolAction).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    sessionId: 'teams:dm:user-aad-id',
    channelId: 'a:teams-current-conversation',
    transport: 'msteams',
  });
});

test('send action rejects Teams cross-session proactive sends', async () => {
  const state = await importFreshMessageToolActions();
  state.setKnownTeamsSessions([
    {
      id: 'teams:dm:user-aad-id',
      guild_id: null,
      channel_id: 'a:teams-current-conversation',
      last_active: '2026-03-13T19:00:00.000Z',
      created_at: '2026-03-13T18:00:00.000Z',
    },
    {
      id: 'teams:dm:other-user',
      guild_id: null,
      channel_id: 'a:other-teams-conversation',
      last_active: '2026-03-13T19:05:00.000Z',
      created_at: '2026-03-13T18:05:00.000Z',
    },
  ]);

  await expect(
    state.runMessageToolAction({
      action: 'send',
      sessionId: 'teams:dm:user-aad-id',
      channelId: 'teams:dm:other-user',
      content: 'hello from the wrong session',
    }),
  ).rejects.toThrow(
    'Teams send is only allowed to the current Teams session. Cross-session proactive Teams sends are not authorized.',
  );
  expect(state.sendToActiveMSTeamsSession).not.toHaveBeenCalled();
});

test('read action does not fall back to current email thread for discord channel targets', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'read',
    sessionId: 'email:peer@example.com',
    channelId: '#dev',
    guildId: '1412305846125203539',
    limit: 50,
  });

  expect(state.getRecentMessages).not.toHaveBeenCalled();
  expect(state.runDiscordToolAction).toHaveBeenCalledWith({
    action: 'read',
    sessionId: 'email:peer@example.com',
    channelId: '#dev',
    guildId: '1412305846125203539',
    limit: 50,
  });
  expect(result).toMatchObject({
    ok: true,
    transport: 'discord',
  });
});

test('send action rejects unsupported local attachments', async () => {
  const state = await importFreshMessageToolActions();

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: 'tui',
      content: 'hello local',
      filePath: 'notes/image.png',
    }),
  ).rejects.toThrow('filePath is not supported for local channel sends.');
});

test('send action rejects WhatsApp sends when WhatsApp is not linked', async () => {
  const state = await importFreshMessageToolActions();
  state.getWhatsAppAuthStatus.mockResolvedValue({ linked: false });

  await expect(
    state.runMessageToolAction({
      action: 'send',
      channelId: '491234567890@s.whatsapp.net',
      content: 'hello whatsapp',
    }),
  ).rejects.toThrow('WhatsApp is not linked.');
  expect(state.sendToWhatsAppChat).not.toHaveBeenCalled();
});

test('non-send actions still delegate to Discord tool actions', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'read',
    channelId: '123456789012345678',
    limit: 10,
  });

  expect(state.runDiscordToolAction).toHaveBeenCalledWith({
    action: 'read',
    channelId: '123456789012345678',
    limit: 10,
  });
  expect(result).toMatchObject({
    ok: true,
    action: 'send',
    transport: 'discord',
  });
});

test.each([
  {
    channel: 'Discord',
    request: () => ({
      action: 'read' as const,
      channelId: '123456789012345678',
      limit: 10,
    }),
  },
  {
    channel: 'Slack',
    request: (sessionId: string) => ({
      action: 'send' as const,
      sessionId,
      content: 'hi',
    }),
  },
])(
  '$channel-bound actions fail without loading $channel when it is not running',
  async ({ request }) => {
    const state = await importFreshMessageToolActions(false, false);

    await expect(
      state.runMessageToolAction(request(state.slackSessionId)),
    ).rejects.toThrow('is not running.');
    expect(state.runDiscordToolAction).not.toHaveBeenCalled();
    expect(state.sendToActiveSlackSession).not.toHaveBeenCalled();
    expect(state.loaders.discordRuntimeLoader.current()).toBeNull();
    expect(state.loaders.slackRuntimeLoader.current()).toBeNull();
  },
);

test('Discord-bound actions wait for a Discord runtime that is still loading', async () => {
  const state = await importFreshMessageToolActions(false, false);
  const loading = state.loaders.discordRuntimeLoader.load();

  await state.runMessageToolAction({
    action: 'read',
    channelId: '123456789012345678',
    limit: 10,
  });

  await loading;
  expect(state.runDiscordToolAction).toHaveBeenCalledTimes(1);
});

test('WhatsApp send results describe sender, recipient and unconfirmed delivery', async () => {
  const state = await importFreshMessageToolActions();

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: 'whatsapp:+49 123 456 7890',
    content: 'hello phone',
  });

  expect(result).toMatchObject({
    ok: true,
    transport: 'whatsapp',
    recipient: '+491234567890',
    deliveryStatus: 'unknown-recipient',
    messageIds: [],
    deliveryConfirmed: false,
  });
  expect(result).not.toHaveProperty('note');
});

test('WhatsApp send results warn when the recipient is the linked account itself', async () => {
  const state = await importFreshMessageToolActions();
  state.getWhatsAppAuthStatus.mockResolvedValueOnce({
    linked: true,
    jid: '491234567890:7@s.whatsapp.net',
  } as never);

  const result = await state.runMessageToolAction({
    action: 'send',
    channelId: '491234567890@s.whatsapp.net',
    content: 'note to self',
  });

  expect(result).toMatchObject({
    ok: true,
    sentFrom: '+491234567890',
    recipient: '+491234567890',
  });
  expect(result.note).toBe('fixture self-chat advisory');
});

test.each(['+15550100200', '', null])(
  'WhatsApp rejects from=%s before text or media sends',
  async (from) => {
    const state = await importFreshMessageToolActions();
    state.getWhatsAppAuthStatus.mockResolvedValue({
      linked: true,
      jid: '15550100100:7@s.whatsapp.net',
    } as never);
    for (const filePath of [undefined, 'notes/image.png']) {
      await expect(
        state.runMessageToolAction({
          action: 'send',
          channelId: 'whatsapp:+15550100200',
          sessionId: 'wa:test',
          content: 'hello',
          from,
          filePath,
        }),
      ).rejects.toThrow('Messages are sent from +15550100100');
    }
    expect(state.sendToWhatsAppChat).not.toHaveBeenCalled();
    expect(state.sendWhatsAppMediaToChat).not.toHaveBeenCalled();
  },
);
