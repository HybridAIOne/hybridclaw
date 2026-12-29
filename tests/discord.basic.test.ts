import { type APIUser, Client, MessageMentions } from 'discord.js';
import { expect, test } from 'vitest';

import { buildResponseText } from '../src/channels/discord/delivery.js';
import {
  buildOptionalReplyContext,
  cleanIncomingContent,
  hasDirectBotMention,
  hasDiscordMessageContentChanged,
  hasLooseBotMention,
  isAddressedToChannel,
  isAllowedSender,
  isAuthorizedCommandUser,
  isTrigger,
  parseCommand,
  renderMessageText,
  shouldIgnoreBotAuthoredMessage,
  shouldReplyInFreeMode,
  shouldSkipFreeReplyBecauseOtherUsersMentioned,
  summarizeEmbeds,
} from '../src/channels/discord/inbound.js';
import {
  type MentionLookup,
  rewriteUserMentions,
} from '../src/channels/discord/mentions.js';

function createLookup(entries: Record<string, string[]>): MentionLookup {
  const byAlias = new Map<string, Set<string>>();
  for (const [alias, ids] of Object.entries(entries)) {
    byAlias.set(alias, new Set(ids));
  }
  return { byAlias };
}

test('rewriteUserMentions rewrites a uniquely-resolved @alias', () => {
  const lookup = createLookup({ alice: ['123456789012345678'] });
  const output = rewriteUserMentions('Ping @alice please.', lookup);
  expect(output).toBe('Ping <@123456789012345678> please.');
});

test('rewriteUserMentions does not rewrite ambiguous aliases', () => {
  const lookup = createLookup({
    bob: ['111111111111111111', '222222222222222222'],
  });
  const output = rewriteUserMentions('hi @bob', lookup);
  expect(output).toBe('hi @bob');
});

test('rewriteUserMentions keeps @everyone and @here untouched', () => {
  const lookup = createLookup({
    everyone: ['333333333333333333'],
    here: ['444444444444444444'],
  });
  const output = rewriteUserMentions('notify @everyone and @here', lookup);
  expect(output).toBe('notify @everyone and @here');
});

test('buildResponseText appends tool footer when tools were used', () => {
  const output = buildResponseText('Done.', [
    'vision_analyze',
    'langfuse__queryMetrics',
  ]);
  expect(output).toBe(
    'Done.\n*Tools: `vision_analyze`, `langfuse__queryMetrics`*',
  );
});

test('buildResponseText leaves text unchanged when no tools were used', () => {
  const output = buildResponseText('Done.');
  expect(output).toBe('Done.');
});

test('cleanIncomingContent maps native agent labels to @slug addressing', () => {
  expect(
    cleanIncomingContent('@"Research Agent" review this', null, '!claw'),
  ).toBe('@Research-Agent review this');
});

test('message updates ignore unchanged content from embed unfurls', () => {
  expect(
    hasDiscordMessageContentChanged(
      'Read https://example.com',
      'Read https://example.com',
    ),
  ).toBe(false);
});

test('message updates recognize user content edits', () => {
  expect(hasDiscordMessageContentChanged('original', 'edited')).toBe(true);
});

test('isTrigger blocks non-command chatter when channel mode is off', () => {
  const shouldTrigger = isTrigger({
    content: 'hello',
    isDm: false,
    commandsOnly: false,
    guildMessageMode: 'off',
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: false,
  });
  expect(shouldTrigger).toBe(false);
});

test('isTrigger still allows prefixed commands when channel mode is off', () => {
  const shouldTrigger = isTrigger({
    content: '!claw status',
    isDm: false,
    commandsOnly: false,
    guildMessageMode: 'off',
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: false,
  });
  expect(shouldTrigger).toBe(true);
});

test('isTrigger allows slash-text commands when channel mode is off', () => {
  const shouldTrigger = isTrigger({
    content: '/status',
    isDm: false,
    commandsOnly: false,
    guildMessageMode: 'off',
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: false,
  });
  expect(shouldTrigger).toBe(true);
});

test('isTrigger allows free-response mode in guild channels', () => {
  const shouldTrigger = isTrigger({
    content: 'Can you review this patch?',
    isDm: false,
    commandsOnly: false,
    guildMessageMode: 'free',
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: false,
  });
  expect(shouldTrigger).toBe(true);
});

test('isTrigger keeps mention mode for plain guild chatter', () => {
  const shouldTrigger = isTrigger({
    content: 'hello',
    isDm: false,
    commandsOnly: false,
    guildMessageMode: 'mention',
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: false,
  });
  expect(shouldTrigger).toBe(false);
});

test('isTrigger allows greeting-only direct messages', () => {
  const shouldTrigger = isTrigger({
    content: 'hey',
    isDm: true,
    commandsOnly: false,
    guildMessageMode: 'free',
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: false,
  });
  expect(shouldTrigger).toBe(true);
});

test('parseCommand recognizes channel command namespace', () => {
  const parsed = parseCommand('!claw channel mode free', null, '!claw');
  expect(parsed).toEqual({
    isCommand: true,
    command: 'channel',
    args: ['mode', 'free'],
  });
});

test('parseCommand recognizes usage command namespace', () => {
  const parsed = parseCommand('!claw usage monthly', null, '!claw');
  expect(parsed).toEqual({
    isCommand: true,
    command: 'usage',
    args: ['monthly'],
  });
});

test('parseCommand recognizes status command namespace', () => {
  const parsed = parseCommand('!claw status', null, '!claw');
  expect(parsed).toEqual({
    isCommand: true,
    command: 'status',
    args: [],
  });
});

test('parseCommand recognizes slash-text status command namespace', () => {
  const parsed = parseCommand('/status', null, '!claw');
  expect(parsed).toEqual({
    isCommand: true,
    command: 'status',
    args: [],
  });
});

test('parseCommand recognizes slash-text reset command namespace', () => {
  const parsed = parseCommand('/reset yes', null, '!claw');
  expect(parsed).toEqual({
    isCommand: true,
    command: 'reset',
    args: ['yes'],
  });
});

test('parseCommand recognizes slash-text agent command namespace', () => {
  const parsed = parseCommand('/agent switch research', null, '!claw');
  expect(parsed).toEqual({
    isCommand: true,
    command: 'agent',
    args: ['switch', 'research'],
  });
});

test('parseCommand recognizes slash-text show command namespace', () => {
  const parsed = parseCommand('/show none', null, '!claw');
  expect(parsed).toEqual({
    isCommand: true,
    command: 'show',
    args: ['none'],
  });
});

test('parseCommand recognizes slash-text dream command namespace', () => {
  const parsed = parseCommand('/dream', null, '!claw');
  expect(parsed).toEqual({
    isCommand: true,
    command: 'dream',
    args: [],
  });
});

test('parseCommand preserves slash-text dream subcommands', () => {
  const parsed = parseCommand('/dream now', null, '!claw');
  expect(parsed).toEqual({
    isCommand: true,
    command: 'dream',
    args: ['now'],
  });
});

test('isTrigger commands-only allows slash-text commands', () => {
  const shouldTrigger = isTrigger({
    content: '/status',
    isDm: false,
    commandsOnly: true,
    guildMessageMode: 'off',
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: false,
  });
  expect(shouldTrigger).toBe(true);
});

test('isTrigger commands-only allows slash-text agent commands', () => {
  const shouldTrigger = isTrigger({
    content: '/agent list',
    isDm: false,
    commandsOnly: true,
    guildMessageMode: 'off',
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: false,
  });
  expect(shouldTrigger).toBe(true);
});

test('buildOptionalReplyContext tells the agent how to skip a reply', () => {
  const context = buildOptionalReplyContext();
  expect(context.startsWith('[Reply policy]\n')).toBe(true);
  expect(context).toContain('respond with ONLY: __MESSAGE_SEND_HANDLED__');
  // Ends with a blank line, like the other context blocks before the message.
  expect(context.endsWith('\n\n')).toBe(true);
});

const BOT_USER: APIUser = {
  id: '111111111111111111',
  username: 'hybridclaw',
  discriminator: '0',
  global_name: null,
  avatar: null,
  bot: true,
};
const OTHER_USER: APIUser = {
  id: '222222222222222222',
  username: 'alice',
  discriminator: '0',
  global_name: null,
  avatar: null,
};

// Real discord.js mention objects, so the test pins the library's semantics
// (its `has()` counts @everyone/@here as mentioning every user by default).
function createMentions(params: {
  client: Client;
  users?: APIUser[];
  everyone?: boolean;
}): MessageMentions {
  const message = { client: params.client, guild: null, content: '' };
  return Reflect.construct(MessageMentions, [
    message,
    params.users ?? [],
    [],
    params.everyone ?? false,
  ]);
}

function createBotClient() {
  const client = new Client({ intents: [] });
  // Constructing a mention of the bot caches its User on the client.
  createMentions({ client, users: [BOT_USER] });
  const botUser = client.users.cache.get(BOT_USER.id);
  if (!botUser) throw new Error('bot user was not cached');
  return { client, botUser };
}

test('hasDirectBotMention counts a direct mention of the bot', () => {
  const { client, botUser } = createBotClient();
  const mentions = createMentions({ client, users: [BOT_USER] });
  expect(hasDirectBotMention(mentions, botUser)).toBe(true);
});

test('hasDirectBotMention ignores @everyone and @here', () => {
  const { client, botUser } = createBotClient();
  const mentions = createMentions({ client, everyone: true });
  // discord.js alone would treat this as a mention of the bot.
  expect(mentions.has(botUser)).toBe(true);
  expect(hasDirectBotMention(mentions, botUser)).toBe(false);
});

test('hasDirectBotMention still counts the bot when named next to @here', () => {
  const { client, botUser } = createBotClient();
  const mentions = createMentions({
    client,
    users: [BOT_USER],
    everyone: true,
  });
  expect(hasDirectBotMention(mentions, botUser)).toBe(true);
});

test('hasDirectBotMention ignores mentions of other users', () => {
  const { client, botUser } = createBotClient();
  const mentions = createMentions({ client, users: [OTHER_USER] });
  expect(hasDirectBotMention(mentions, botUser)).toBe(false);
});

test('hasDirectBotMention is false before the bot user is known', () => {
  const { client } = createBotClient();
  const mentions = createMentions({ client, everyone: true });
  expect(hasDirectBotMention(mentions, null)).toBe(false);
});

test('mention mode does not trigger on an @here announcement', () => {
  const { client, botUser } = createBotClient();
  const mentions = createMentions({ client, everyone: true });
  const shouldTrigger = isTrigger({
    content: '@here Ich starte dann mal das Update',
    isDm: false,
    commandsOnly: false,
    guildMessageMode: 'mention',
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: hasDirectBotMention(mentions, botUser),
  });
  expect(shouldTrigger).toBe(false);
});

test('free mode does not reply to an @here status update', () => {
  const { client, botUser } = createBotClient();
  const mentions = createMentions({ client, everyone: true });
  const content = '@here Ich starte dann mal das Update';
  const shouldReply = shouldReplyInFreeMode({
    guildMessageMode: 'free',
    content,
    hasBotMention: hasDirectBotMention(mentions, botUser),
    isAddressedToChannel: isAddressedToChannel(content),
    hasPrefixInvocation: false,
    isReplyToBot: false,
    hasAttachments: false,
  });
  expect(shouldReply).toBe(false);
});

test('free-mode skips non-bot user mentions', () => {
  const shouldSkip = shouldSkipFreeReplyBecauseOtherUsersMentioned({
    guildMessageMode: 'free',
    hasBotMention: false,
    hasPrefixInvocation: false,
    botUserId: '111',
    mentionedUserIds: ['222'],
  });
  expect(shouldSkip).toBe(true);
});

test('free-mode does not skip when bot is mentioned', () => {
  const shouldSkip = shouldSkipFreeReplyBecauseOtherUsersMentioned({
    guildMessageMode: 'free',
    hasBotMention: true,
    hasPrefixInvocation: false,
    botUserId: '111',
    mentionedUserIds: ['111', '222'],
  });
  expect(shouldSkip).toBe(false);
});

test('free-mode replies to actionable questions', () => {
  const shouldReply = shouldReplyInFreeMode({
    guildMessageMode: 'free',
    content: 'Can you review this patch?',
    hasBotMention: false,
    hasPrefixInvocation: false,
    isReplyToBot: false,
    hasAttachments: false,
  });
  expect(shouldReply).toBe(true);
});

test('free-mode replies to plain-text bot-name mentions', () => {
  const hasLooseMention = hasLooseBotMention('hybridclaw, thoughts on this?', [
    'HybridClaw',
    'claw',
  ]);
  expect(hasLooseMention).toBe(true);

  const shouldReply = shouldReplyInFreeMode({
    guildMessageMode: 'free',
    content: 'hybridclaw please take a look',
    hasBotMention: false,
    hasLooseBotMention: true,
    hasPrefixInvocation: false,
    isReplyToBot: false,
    hasAttachments: false,
  });
  expect(shouldReply).toBe(true);
});

test('free-mode replies to channel-addressed messages', () => {
  expect(isAddressedToChannel('Hey everyone, quick status update')).toBe(true);

  const shouldReply = shouldReplyInFreeMode({
    guildMessageMode: 'free',
    content: 'Hey everyone, quick status update',
    hasBotMention: false,
    hasPrefixInvocation: false,
    isAddressedToChannel: true,
    isReplyToBot: false,
    hasAttachments: false,
  });
  expect(shouldReply).toBe(true);
});

test('free-mode ignores low-signal acknowledgements', () => {
  const shouldReply = shouldReplyInFreeMode({
    guildMessageMode: 'free',
    content: 'ok',
    hasBotMention: false,
    hasPrefixInvocation: false,
    isReplyToBot: false,
    hasAttachments: false,
  });
  expect(shouldReply).toBe(false);
});

test('free-mode allows reply-to-bot followups', () => {
  const shouldReply = shouldReplyInFreeMode({
    guildMessageMode: 'free',
    content: 'sure',
    hasBotMention: false,
    hasPrefixInvocation: false,
    isReplyToBot: true,
    hasAttachments: false,
  });
  expect(shouldReply).toBe(true);
});

test('sender allowlist admits everyone when empty and only listed ids otherwise', () => {
  expect(isAllowedSender({ allowFrom: [], userId: '222' })).toBe(true);
  expect(isAllowedSender({ allowFrom: [' 111 '], userId: '111' })).toBe(true);
  expect(isAllowedSender({ allowFrom: ['111'], userId: '222' })).toBe(false);
});

test('command access allows all users in public mode', () => {
  const authorized = isAuthorizedCommandUser({
    mode: 'public',
    userId: '222',
    allowedUserIds: ['111'],
    legacyCommandUserId: '333',
  });
  expect(authorized).toBe(true);
});

test('command access enforces allowlist in restricted mode', () => {
  const authorized = isAuthorizedCommandUser({
    mode: 'restricted',
    userId: '222',
    allowedUserIds: ['111', '222'],
  });
  expect(authorized).toBe(true);
  const denied = isAuthorizedCommandUser({
    mode: 'restricted',
    userId: '333',
    allowedUserIds: ['111', '222'],
  });
  expect(denied).toBe(false);
});

test('command access uses legacy commandUserId in restricted mode', () => {
  const authorized = isAuthorizedCommandUser({
    mode: 'restricted',
    userId: '777',
    allowedUserIds: [],
    legacyCommandUserId: '777',
  });
  expect(authorized).toBe(true);
});

const BOT_SELF_ID = '999999999999999999';
const ALERTS_CHANNEL_ID = '111111111111111111';
const GENERAL_CHANNEL_ID = '222222222222222222';

test('bot-authored messages stay ignored in non-allowlisted channels', () => {
  expect(
    shouldIgnoreBotAuthoredMessage({
      authorId: '333333333333333333',
      authorIsBot: true,
      botUserId: BOT_SELF_ID,
      channelId: GENERAL_CHANNEL_ID,
      botMessageChannels: [ALERTS_CHANNEL_ID],
    }),
  ).toBe(true);
});

test('bot-authored messages trigger in allowlisted channels', () => {
  expect(
    shouldIgnoreBotAuthoredMessage({
      authorId: '333333333333333333',
      authorIsBot: true,
      botUserId: BOT_SELF_ID,
      channelId: ALERTS_CHANNEL_ID,
      botMessageChannels: [ALERTS_CHANNEL_ID],
    }),
  ).toBe(false);
});

test('our own messages are ignored even in allowlisted channels', () => {
  expect(
    shouldIgnoreBotAuthoredMessage({
      authorId: BOT_SELF_ID,
      authorIsBot: true,
      botUserId: BOT_SELF_ID,
      channelId: ALERTS_CHANNEL_ID,
      botMessageChannels: [ALERTS_CHANNEL_ID],
    }),
  ).toBe(true);
});

test('bot-authored messages are ignored while our own user id is unknown', () => {
  expect(
    shouldIgnoreBotAuthoredMessage({
      authorId: '333333333333333333',
      authorIsBot: true,
      botUserId: null,
      channelId: ALERTS_CHANNEL_ID,
      botMessageChannels: [ALERTS_CHANNEL_ID],
    }),
  ).toBe(true);
});

test('human messages are unaffected by the bot allowlist', () => {
  expect(
    shouldIgnoreBotAuthoredMessage({
      authorId: '444444444444444444',
      authorIsBot: false,
      botUserId: BOT_SELF_ID,
      channelId: GENERAL_CHANNEL_ID,
      botMessageChannels: [],
    }),
  ).toBe(false);
});

// --- Embed-only messages (alert webhooks) ---------------------------------
// Unassuming prose on purpose: no question mark, request verb, problem signal
// or inline code, so it exercises the relevance gate the way an alert does.
const ALERT_EMBED = {
  author: { name: 'CI' },
  title: 'Build succeeded',
  description: 'Pipeline finished in 4m 12s',
  url: 'https://example.com/runs/1',
  footer: { text: 'triggered by scheduler' },
  fields: [{ name: 'Environment', value: 'staging' }],
};

test('summarizeEmbeds renders an embed as text', () => {
  expect(summarizeEmbeds([ALERT_EMBED])).toBe(
    [
      'CI',
      'Build succeeded',
      'Pipeline finished in 4m 12s',
      'Environment: staging',
      'triggered by scheduler',
      'https://example.com/runs/1',
    ].join('\n'),
  );
});

test('summarizeEmbeds renders nothing for an embed with no text', () => {
  // e.g. an image-only embed — the agent must not be handed a blank turn.
  for (const embeds of [[], [{}], [{ title: '  ' }]]) {
    expect(summarizeEmbeds(embeds)).toBe('');
  }
});

test('summarizeEmbeds bounds what one message can contribute', () => {
  const many = summarizeEmbeds([1, 2, 3, 4].map((n) => ({ title: `e${n}` })));
  expect(many).toContain('e3');
  expect(many).not.toContain('e4');

  const fields = summarizeEmbeds([
    {
      fields: Array.from({ length: 12 }, (_u, i) => ({
        name: `f${i}`,
        value: 'v',
      })),
    },
  ]);
  expect(fields).toContain('f5: v');
  expect(fields).not.toContain('f6: v');

  const long = summarizeEmbeds([{ title: 'x'.repeat(5000) }]);
  expect(long.length).toBeLessThanOrEqual(600);
  expect(long.endsWith('…')).toBe(true);
});

test('the free-mode gate lets an allowlisted alert through, but not an empty one', () => {
  const base = {
    guildMessageMode: 'free' as const,
    hasBotMention: false,
    hasPrefixInvocation: false,
    isReplyToBot: false,
    hasAttachments: false,
  };
  const content = summarizeEmbeds([ALERT_EMBED]);
  expect(shouldReplyInFreeMode({ ...base, content })).toBe(false);
  expect(
    shouldReplyInFreeMode({ ...base, content, isAllowlistedBotMessage: true }),
  ).toBe(true);
  expect(
    shouldReplyInFreeMode({
      ...base,
      content: '',
      isAllowlistedBotMessage: true,
    }),
  ).toBe(false);
});

test('an allowlisted bot message triggers in mention mode but not when handling is off', () => {
  const base = {
    content: '',
    text: '[embed] Build failed',
    isDm: false,
    commandsOnly: false,
    prefix: '!claw',
    botMentionRegex: null,
    hasBotMention: false,
    isAllowlistedBotMessage: true,
  };
  expect(isTrigger({ ...base, guildMessageMode: 'mention' })).toBe(true);
  expect(isTrigger({ ...base, guildMessageMode: 'off' })).toBe(false);
  expect(
    isTrigger({
      ...base,
      guildMessageMode: 'mention',
      isAllowlistedBotMessage: false,
    }),
  ).toBe(false);
});

test('suppress patterns match the rendered text of an embed-only message', () => {
  expect(
    isTrigger({
      content: '',
      text: '[embed] Build succeeded',
      isDm: false,
      commandsOnly: false,
      guildMessageMode: 'free',
      prefix: '!claw',
      botMentionRegex: null,
      hasBotMention: false,
      suppressPatterns: ['build succeeded'],
      isAllowlistedBotMessage: true,
    }),
  ).toBe(false);
});

test('an allowlisted alert that pings other users is not skipped', () => {
  const base = {
    guildMessageMode: 'free' as const,
    hasBotMention: false,
    hasPrefixInvocation: false,
    botUserId: 'bot',
    mentionedUserIds: ['oncall'],
  };
  expect(shouldSkipFreeReplyBecauseOtherUsersMentioned(base)).toBe(true);
  expect(
    shouldSkipFreeReplyBecauseOtherUsersMentioned({
      ...base,
      isAllowlistedBotMessage: true,
    }),
  ).toBe(false);
});

const LINK_PREVIEW_EMBED = {
  data: { type: 'article' },
  title: 'Example article',
  description: 'Preview text of the linked page',
  url: 'https://example.com/article',
};

test('renderMessageText falls back from content to embeds to attachments to system text', () => {
  const base = { botMentionRegex: null, prefix: '!claw' };
  expect(
    renderMessageText({
      ...base,
      content: '!claw hello',
      embeds: [LINK_PREVIEW_EMBED],
      attachmentNames: ['a.png'],
    }),
  ).toBe('hello');
  expect(
    renderMessageText({
      ...base,
      content: '',
      embeds: [ALERT_EMBED],
      attachmentNames: [],
    }),
  ).toBe(`[embed] ${summarizeEmbeds([ALERT_EMBED])}`);
  expect(
    renderMessageText({
      ...base,
      content: ' ',
      embeds: [{}],
      attachmentNames: ['a.png', null, ' b.pdf '],
    }),
  ).toBe('[attachments] a.png, b.pdf');
  expect(
    renderMessageText({
      ...base,
      content: '',
      embeds: [],
      attachmentNames: [],
      systemContent: 'pinned a message',
    }),
  ).toBe('[system] pinned a message');
  expect(
    renderMessageText({
      ...base,
      content: '',
      embeds: [],
      attachmentNames: [],
    }),
  ).toBe('');
});

test('renderMessageText keeps the rich embeds a bot posts under its headline', () => {
  const base = { botMentionRegex: null, prefix: '!claw', attachmentNames: [] };
  // A webhook post with a headline in content and the data in embed fields.
  const report = {
    data: { type: 'rich' },
    fields: [
      { name: 'Totals', value: 'Billed 0.33\nUpstream 11.57' },
      { name: 'Health', value: 'all green' },
    ],
  };
  expect(
    renderMessageText({ ...base, content: 'Daily summary', embeds: [report] }),
  ).toBe(
    'Daily summary\n[embed] Totals: Billed 0.33\nUpstream 11.57\nHealth: all green',
  );
  // Link previews only echo the URL already in the content.
  expect(
    renderMessageText({
      ...base,
      content: 'see https://example.com/article',
      embeds: [LINK_PREVIEW_EMBED, report],
    }),
  ).toBe(
    `see https://example.com/article\n[embed] ${summarizeEmbeds([report])}`,
  );
  expect(
    renderMessageText({
      ...base,
      content: 'see https://example.com/article',
      embeds: [LINK_PREVIEW_EMBED],
    }),
  ).toBe('see https://example.com/article');
  // Without content a preview is still the only readable text.
  expect(
    renderMessageText({ ...base, content: '', embeds: [LINK_PREVIEW_EMBED] }),
  ).toBe(`[embed] ${summarizeEmbeds([LINK_PREVIEW_EMBED])}`);
  // The embed part stays bounded by summarizeEmbeds.
  const huge = renderMessageText({
    ...base,
    content: 'headline',
    embeds: [{ description: 'x'.repeat(5000) }],
  });
  expect(huge.length).toBeLessThanOrEqual('headline\n[embed] '.length + 600);
  // A forwarded post keeps its embeds the same way.
  expect(
    renderMessageText({
      ...base,
      content: '',
      embeds: [],
      forwarded: [
        { content: 'Daily summary', embeds: [report], attachmentNames: [] },
      ],
    }),
  ).toBe(`[forwarded] Daily summary\n[embed] ${summarizeEmbeds([report])}`);
});

test('renderMessageText reads a forwarded message when the outer message is empty', () => {
  const base = { botMentionRegex: null, prefix: '!claw' };
  // A Discord forward: empty outer content, the original lives in a snapshot.
  expect(
    renderMessageText({
      ...base,
      content: '',
      embeds: [],
      attachmentNames: [],
      forwarded: [
        { content: 'Original text', embeds: [], attachmentNames: [] },
      ],
    }),
  ).toBe('[forwarded] Original text');
  // Forwarded embed-only bot cards (alerts, feedback reports) stay readable.
  expect(
    renderMessageText({
      ...base,
      content: '',
      embeds: [],
      attachmentNames: [],
      forwarded: [{ content: '', embeds: [ALERT_EMBED], attachmentNames: [] }],
    }),
  ).toBe(`[forwarded] [embed] ${summarizeEmbeds([ALERT_EMBED])}`);
  expect(
    renderMessageText({
      ...base,
      content: '',
      embeds: [],
      attachmentNames: [],
      forwarded: [{ content: '', embeds: [], attachmentNames: ['shot.png'] }],
    }),
  ).toBe('[forwarded] [attachments] shot.png');
  // Own text still wins; an unreadable forward falls through to embeds.
  expect(
    renderMessageText({
      ...base,
      content: 'own text',
      embeds: [],
      attachmentNames: [],
      forwarded: [
        { content: 'Original text', embeds: [], attachmentNames: [] },
      ],
    }),
  ).toBe('own text');
  expect(
    renderMessageText({
      ...base,
      content: '',
      embeds: [ALERT_EMBED],
      attachmentNames: [],
      forwarded: [{ content: '', embeds: [], attachmentNames: [] }],
    }),
  ).toBe(`[embed] ${summarizeEmbeds([ALERT_EMBED])}`);
});
