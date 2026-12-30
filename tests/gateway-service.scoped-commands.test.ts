import fs from 'node:fs';

import { expect, test } from 'vitest';

import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-gateway-scoped-commands-',
});

async function load() {
  setupHome();
  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );
  const { DEVICE_TOKEN_ACTIONS, OWNER_DEVICE_TOKEN_ACTIONS } = await import(
    '../src/gateway/device-grants.ts'
  );
  const rbac = await import('../src/security/admin-rbac.ts');
  initDatabase({ quiet: true });
  // A web turn, as the HTTP gateway hands it on with the caller's actions.
  const run = (
    args: string[],
    adminActions?: string[],
    chat: { guildId?: string; channelId?: string } = {},
  ) =>
    handleGatewayCommand({
      sessionId: 'web-chat',
      guildId: null,
      channelId: 'web',
      args,
      userId: 'web-user',
      adminActions,
      ...chat,
    });
  const roleActions = (role: string) =>
    rbac.adminActionClaimList({ role }) as string[];
  return { run, DEVICE_TOKEN_ACTIONS, OWNER_DEVICE_TOKEN_ACTIONS, roleActions };
}

test('a phone that may only chat cannot reach local secrets, env, config or memory', async () => {
  const { run, DEVICE_TOKEN_ACTIONS, OWNER_DEVICE_TOKEN_ACTIONS } =
    await load();
  // The local operator stores what a phone must not see.
  expect((await run(['secret', 'set', 'PHONE_TEST', 'hunter2'])).kind).not.toBe(
    'error',
  );
  expect((await run(['env', 'set', 'PHONE_ENV', 'plain-value'])).kind).not.toBe(
    'error',
  );

  for (const phone of [
    [...DEVICE_TOKEN_ACTIONS],
    [...OWNER_DEVICE_TOKEN_ACTIONS],
  ]) {
    for (const args of [
      ['secret', 'list'],
      ['secret', 'set', 'PHONE_TEST', 'overwritten'],
      ['secret', 'unset', 'PHONE_TEST'],
      ['secret', 'route', 'list'],
      ['env', 'list'],
      ['env', 'show', 'PHONE_ENV'],
      ['config'],
      ['config', 'get', 'voice'],
      ['memory', 'inspect'],
      ['policy', 'list'],
      ['auth', 'status', 'hybridai'],
      ['voice', 'info'],
      ['voice', 'call', '+15551234567'],
      ['speech', 'provider', 'openai'],
      ['skill', 'install', 'some-skill'],
      ['skill', 'unblock', 'some-skill'],
      ['plugin', 'enable', 'some-plugin'],
      ['agent', 'install', '/tmp/local.claw'],
    ]) {
      const result = await run(args, phone);
      expect(result.kind, args.join(' ')).toBe('error');
      expect(result.text, args.join(' ')).not.toContain('hunter2');
      expect(result.text, args.join(' ')).not.toContain('plain-value');
    }
  }
  // Nothing was overwritten or removed.
  expect((await run(['secret', 'list'])).text).toContain('PHONE_TEST');
  expect((await run(['env', 'list'])).text).toContain('PHONE_ENV=plain-value');
});

test('a scoped caller runs what its admin role allows', async () => {
  const { run, roleActions } = await load();
  const secretManager = roleActions('admin:secret-manager');
  const viewer = roleActions('admin.viewer');
  const owner = roleActions('admin:owner');

  expect((await run(['secret', 'set', 'TEAM_TEST', 'x'], owner)).kind).not.toBe(
    'error',
  );
  expect((await run(['secret', 'list'], secretManager)).text).toContain(
    'TEAM_TEST',
  );
  expect((await run(['secret', 'list'], viewer)).kind).toBe('error');
  // Env values are plaintext: reading them asks as much as changing config.
  expect((await run(['env', 'list'], secretManager)).kind).toBe('error');
  expect((await run(['env', 'list'], owner)).kind).not.toBe('error');
  expect((await run(['config'], viewer)).kind).not.toBe('error');
  expect(
    (await run(['config', 'set', 'voice.enabled', 'true'], viewer)).kind,
  ).toBe('error');
  // A wildcard claim is the local operator's equal.
  expect((await run(['env', 'list'], ['*'])).kind).not.toBe('error');
});

const MCP_SERVER = JSON.stringify({
  transport: 'http',
  url: 'https://mcp.example.com/mcp',
});
const GUILD = { guildId: 'guild-1', channelId: 'channel-1' };

// Commands with an effect or a view beyond the caller's own chat, and the
// admin action each needs.
const BEYOND_OWN_CHAT: Array<
  [command: string[], action: string, chat?: typeof GUILD]
> = [
  [['mcp'], 'admin.mcp.read'],
  [['mcp', 'status', 'docs'], 'admin.mcp.read'],
  [['mcp', 'add', 'extra', MCP_SERVER], 'admin.mcp.write'],
  [['mcp', 'toggle', 'docs'], 'admin.mcp.write'],
  [['mcp', 'reconnect', 'docs'], 'admin.mcp.write'],
  [['mcp', 'logout', 'docs'], 'admin.mcp.write'],
  [['mcp', 'remove', 'docs'], 'admin.mcp.delete'],
  [['sessions'], 'admin.sessions.read'],
  [['sessions', 'active'], 'admin.sessions.read'],
  [['sessions', 'clear-active'], 'admin.sessions.delete'],
  [
    ['sessions', 'prune', '--older-than', '30d', '--confirm'],
    'admin.sessions.delete',
  ],
  [['export', 'session', 'other-chat'], 'admin.sessions.read'],
  [['export', 'trace', 'other-chat'], 'admin.sessions.read'],
  [['export', 'trace', 'all'], 'admin.sessions.read'],
  [['ralph', 'set', '5'], 'admin.config.write'],
  [['ralph', '5'], 'admin.config.write'],
  [['dream', 'off'], 'admin.config.write'],
  [['bot', 'clear'], 'admin.config.write'],
  [['channel', 'policy', 'open'], 'admin.channels.write', GUILD],
  [['channel', 'mode', 'free'], 'admin.channels.write', GUILD],
  [['agent', 'install'], 'admin.agents.write'],
  [['plugin'], 'admin.plugins.read'],
  [['plugin', 'config', 'demo-plugin'], 'admin.config.read'],
  [['plugin', 'config', 'demo-plugin', 'key'], 'admin.config.read'],
  [['plugin', 'config', 'demo-plugin', 'key', 'x'], 'admin.config.write'],
  [['plugin', 'config', 'demo-plugin', 'key', '', 'x'], 'admin.config.write'],
  [['plugin', 'uninstall', 'demo-plugin'], 'admin.config.write'],
  [['plugin', 'reload'], 'admin.config.write'],
  [['skill', 'runs', 'demo-skill'], 'admin.skills.read'],
  [['skill', 'disable', 'demo-skill'], 'admin.skills.write'],
  [['skill', 'learn', 'demo-skill', '--apply'], 'admin.skills.write'],
  [['skill', 'import'], 'admin.skills.write'],
  [['skill', 'sync'], 'admin.skills.write'],
  [['usage', 'daily'], 'admin.statistics.read'],
  [['usage', 'model'], 'admin.statistics.read'],
  [['reset'], 'admin.agents.delete'],
  [['reset', 'yes'], 'admin.agents.delete'],
];

async function loadWithOtherChat() {
  const loaded = await load();
  const { memoryService } = await import('../src/memory/memory-service.ts');
  const { withInitializedMemoryDatabase } = await import(
    '../src/memory/database.ts'
  );
  const { runtimeConfigPath } = await import('../src/config/runtime-config.ts');
  const other = memoryService.getOrCreateSession('other-chat', null, 'web');
  memoryService.storeMessage({
    sessionId: other.id,
    userId: 'user_b',
    username: null,
    role: 'user',
    content: 'private words',
  });
  withInitializedMemoryDatabase((db) =>
    db
      .prepare('UPDATE sessions SET last_active = ? WHERE id = ?')
      .run('2026-01-01 00:00:00', other.id),
  );
  await loaded.run(['mcp', 'add', 'docs', MCP_SERVER]);
  const readState = () => ({
    config: fs.readFileSync(runtimeConfigPath(), 'utf-8'),
    otherChat: memoryService.getSessionById(other.id)?.message_count,
  });
  return { ...loaded, readState };
}

test('a phone that may only chat stays within its own chat', async () => {
  const { run, readState, DEVICE_TOKEN_ACTIONS, OWNER_DEVICE_TOKEN_ACTIONS } =
    await loadWithOtherChat();
  const before = readState();
  expect(before).toMatchObject({
    config: expect.stringContaining('mcp.example.com'),
    otherChat: 1,
  });

  for (const phone of [DEVICE_TOKEN_ACTIONS, OWNER_DEVICE_TOKEN_ACTIONS]) {
    for (const [command, action, chat] of BEYOND_OWN_CHAT) {
      const result = await run(command, [...phone], chat);
      expect(result, command.join(' ')).toMatchObject({
        kind: 'error',
        title: 'Command Restricted',
        text: expect.stringContaining(action),
      });
    }
  }
  expect(readState()).toEqual(before);

  // What belongs to the chat itself still works.
  for (const command of [
    ['sessions', 'list'],
    ['ralph'],
    ['dream', 'status'],
    ['bot', 'info'],
    ['usage'],
    ['skill', 'list'],
    ['reset', 'no'],
  ]) {
    const result = await run(command, [...DEVICE_TOKEN_ACTIONS]);
    expect(result.kind, command.join(' ')).not.toBe('error');
  }
});

test('a chat may be exported by who may read its history', async () => {
  const { run, DEVICE_TOKEN_ACTIONS, OWNER_DEVICE_TOKEN_ACTIONS } =
    await loadWithOtherChat();

  expect((await run(['export'], [...DEVICE_TOKEN_ACTIONS])).text).toContain(
    'chat.history',
  );
  expect((await run(['export'], [...OWNER_DEVICE_TOKEN_ACTIONS])).kind).toBe(
    'info',
  );
  expect(
    (await run(['export'], ['chat.send', 'admin.sessions.read'])).kind,
  ).toBe('info');
});

test('the action a command asks for is enough to run it', async () => {
  const { run, readState } = await loadWithOtherChat();

  for (const [command, action, chat] of BEYOND_OWN_CHAT) {
    // Some fail for another reason, `/skill import` with an error of its own.
    const outcome = await run(command, ['chat.send', action], chat).then(
      ({ title }) => title,
      (error: Error) => error.message,
    );
    expect(outcome, command.join(' ')).not.toBe('Command Restricted');
  }
  const after = readState();
  expect(after.otherChat).toBeUndefined();
  expect(JSON.parse(after.config)).toMatchObject({
    discord: { groupPolicy: 'open' },
    mcpServers: { extra: { url: 'https://mcp.example.com/mcp' } },
    proactive: { ralph: { maxIterations: 5 } },
  });
});

test('a channel user, who carries no claims, is not affected', async () => {
  const { run } = await loadWithOtherChat();

  for (const command of [
    ['mcp', 'list'],
    ['channel', 'policy', 'open'],
  ]) {
    const result = await run(command, undefined, GUILD);
    expect(result.kind, command.join(' ')).not.toBe('error');
  }
});
