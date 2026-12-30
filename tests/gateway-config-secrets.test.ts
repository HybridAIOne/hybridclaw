import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-config-secrets-',
});

const STORED = {
  WEB_API_TOKEN: 'secret-web-token',
  TELEGRAM_BOT_TOKEN: 'secret-telegram',
  TEAM_MAILBOX_PASSWORD: 'secret-team-mailbox',
  LOCAL_ENDPOINT_BOX_API_KEY: 'secret-endpoint',
  SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T000/B000/secret-slack',
};

const ref = (id: keyof typeof STORED) => ({ source: 'store', id });

function mailbox(name: string, password: unknown) {
  return {
    agentId: name,
    address: `${name}@example.com`,
    password,
    imapHost: 'imap.example.com',
    smtpHost: 'smtp.example.com',
  };
}

// Every place a secret can be, as text and as a reference.
function withSecrets(config: Record<string, Record<string, unknown>>) {
  Object.assign(config.ops, {
    webApiToken: ref('WEB_API_TOKEN'),
    gatewayApiToken: 'secret-gateway-token',
  });
  Object.assign(config.email, {
    password: 'secret-email',
    accounts: [
      mailbox('sales', 'secret-sales-mailbox'),
      mailbox('support', 'secret-support-mailbox'),
      mailbox('team', ref('TEAM_MAILBOX_PASSWORD')),
    ],
  });
  config.imessage.password = 'secret-imessage';
  config.telegram = { botToken: ref('TELEGRAM_BOT_TOKEN') };
  config.threema = { secret: 'secret-threema' };
  config.voice = { twilio: { authToken: 'secret-twilio' } };
  config.slackWebhook = {
    webhooks: { default: { webhook_url: ref('SLACK_WEBHOOK_URL') } },
  };
  config.local = {
    backends: { vllm: { apiKey: 'secret-vllm' } },
    endpoints: [
      {
        name: 'box',
        type: 'vllm',
        enabled: true,
        baseUrl: 'http://127.0.0.1:8000/v1',
        apiKey: ref('LOCAL_ENDPOINT_BOX_API_KEY'),
      },
    ],
  };
  config.media = {
    audio: {
      models: [
        {
          type: 'provider',
          provider: 'openai',
          headers: { 'X-Key': 'secret-audio-header' },
          query: { key: 'secret-audio-query' },
        },
      ],
    },
  };
  config.mcpServers = {
    files: { transport: 'stdio', command: 'files', env: { KEY: 'secret-env' } },
    remote: {
      transport: 'http',
      url: 'https://mcp.example.com/mcp',
      headers: { Authorization: 'Bearer secret-header' },
    },
  };
  return config;
}

const SECRETS = [
  'secret-web-token',
  'secret-gateway-token',
  'secret-email',
  'secret-sales-mailbox',
  'secret-support-mailbox',
  'secret-team-mailbox',
  'secret-imessage',
  'secret-telegram',
  'secret-threema',
  'secret-twilio',
  'secret-slack',
  'secret-vllm',
  'secret-endpoint',
  'secret-audio-header',
  'secret-audio-query',
  'secret-env',
  'secret-header',
];

async function load() {
  const configPath = path.join(setupHome(), '.hybridclaw', 'config.json');
  const secrets = await import('../src/security/runtime-secrets.ts');
  secrets.saveNamedRuntimeSecrets(STORED);
  const example = JSON.parse(fs.readFileSync('config.example.json', 'utf-8'));
  fs.writeFileSync(configPath, JSON.stringify(withSecrets(example)));

  const runtimeConfig = await import('../src/config/runtime-config.ts');
  const { initDatabase } = await import('../src/memory/db.ts');
  const gateway = await import('../src/gateway/gateway-service.ts');
  initDatabase({ quiet: true });
  runtimeConfig.reloadRuntimeConfig('test');
  const command = async (...args: string[]) =>
    (
      await gateway.handleGatewayCommand({
        sessionId: 'web-chat',
        guildId: null,
        channelId: 'web',
        userId: 'web-user',
        args,
      })
    ).text;
  return {
    ...gateway,
    command,
    getRuntimeConfig: runtimeConfig.getRuntimeConfig,
    updateRuntimeConfig: runtimeConfig.updateRuntimeConfig,
    readConfigFile: () => fs.readFileSync(configPath, 'utf-8'),
    writeConfigFile: (config: unknown) =>
      fs.writeFileSync(configPath, JSON.stringify(config)),
  };
}

test('nothing that shows the config shows a secret in it', async () => {
  const gateway = await load();
  // The gateway itself has them all.
  const inUse = JSON.stringify(gateway.getRuntimeConfig());
  expect(SECRETS.filter((secret) => !inUse.includes(secret))).toEqual([]);

  const shown = {
    'admin config': JSON.stringify(gateway.getGatewayAdminConfig()),
    'admin config after a save': JSON.stringify(
      gateway.saveGatewayAdminConfig(gateway.getGatewayAdminConfig().config),
    ),
    'admin mcp': JSON.stringify(gateway.getGatewayAdminMcp()),
    '/config': await gateway.command('config'),
    '/config reload': await gateway.command('config', 'reload'),
    '/config get': (
      await Promise.all(
        [
          'ops.webApiToken',
          'email',
          'mcpServers',
          'mcpServers.files.env.KEY',
          'slackWebhook',
        ].map((key) => gateway.command('config', 'get', key)),
      )
    ).join('\n'),
  };
  for (const [where, text] of Object.entries(shown)) {
    expect(text, where).toContain('(hidden: ');
    expect(
      SECRETS.filter((secret) => text.includes(secret)),
      where,
    ).toEqual([]);
  }
});

test('a config setting that is named like a secret is hidden', async () => {
  await load();
  const { DEFAULT_RUNTIME_CONFIG } = await import(
    '../src/config/runtime-config.ts'
  );
  const { hideConfigSecrets } = await import(
    '../src/config/runtime-config-secrets.ts'
  );
  const config = structuredClone(DEFAULT_RUNTIME_CONFIG);
  const named: string[] = [];
  const fill = (value: unknown, trail: string[]) => {
    if (value === null || typeof value !== 'object') return;
    const container = value as Record<string, unknown>;
    for (const [key, entry] of Object.entries(container)) {
      if (
        typeof entry === 'string' &&
        /(token|password|secret|apiKey)$/i.test(key)
      ) {
        container[key] = 'visible-secret';
        named.push([...trail, key].join('.'));
      } else fill(entry, [...trail, key]);
    }
  };
  fill(config, []);

  expect(named).toContain('telegram.botToken');
  expect(JSON.stringify(hideConfigSecrets(config))).not.toContain(
    'visible-secret',
  );
});

test('saving the shown config keeps every secret', async () => {
  const gateway = await load();
  gateway.saveGatewayAdminConfig(gateway.getGatewayAdminConfig().config);
  const configBefore = gateway.getRuntimeConfig();
  const fileBefore = gateway.readConfigFile();

  const { config } = gateway.getGatewayAdminConfig();
  config.ops.logRequests = !config.ops.logRequests;
  gateway.saveGatewayAdminConfig(config);
  config.ops.logRequests = !config.ops.logRequests;
  gateway.saveGatewayAdminConfig(config);

  expect(gateway.getRuntimeConfig()).toEqual(configBefore);
  expect(JSON.parse(gateway.readConfigFile())).toEqual(JSON.parse(fileBefore));
  expect(fileBefore).not.toContain('(hidden');
  expect(fileBefore).not.toContain('secret-web-token');
});

test('a secret can be changed, cleared and follows its entry in a list', async () => {
  const gateway = await load();
  const { config } = gateway.getGatewayAdminConfig();
  config.imessage.password = 'new-imessage';
  config.threema.secret = '';
  config.email.password = ` ${config.email.password}\n`;
  config.email.accounts.shift();
  gateway.saveGatewayAdminConfig(config);

  const saved = gateway.getRuntimeConfig();
  expect(saved.imessage.password).toBe('new-imessage');
  expect(saved.threema.secret).toBe('');
  expect(saved.email.password).toBe('secret-email');
  expect(saved.email.accounts[0]).toMatchObject({
    address: 'support@example.com',
    password: 'secret-support-mailbox',
  });
});

test('a list that changed since it was shown keeps each secret at its entry', async () => {
  const gateway = await load();
  const { config } = gateway.getGatewayAdminConfig();
  gateway.updateRuntimeConfig((draft) => {
    draft.email.accounts.shift();
    draft.email.accounts[0].password = 'secret-support-new';
    draft.media.audio.models.unshift({
      type: 'provider',
      provider: 'groq',
      headers: { 'X-Key': 'secret-other-header' },
    });
  });

  // The mailbox that is gone comes back in this save, without its password.
  expect(() => gateway.saveGatewayAdminConfig(config)).toThrow(
    /email\.accounts\.sales sales@example\.com\.password: enter the value/,
  );
  config.email.accounts[0].password = 'typed-again';
  gateway.saveGatewayAdminConfig(config);

  const { email, media } = gateway.getRuntimeConfig();
  expect(email.accounts.map(({ password }) => password)).toEqual([
    'typed-again',
    'secret-support-new',
    'secret-team-mailbox',
  ]);
  expect(media.audio.models).toMatchObject([
    { headers: { 'X-Key': 'secret-audio-header' } },
  ]);
});

test('entries of one name in a list keep their secrets', async () => {
  const gateway = await load();
  const models = ['one', 'two', 'three'].map((name) => ({
    type: 'provider' as const,
    provider: 'openai' as const,
    headers: { 'X-Key': `secret-${name}` },
  }));
  gateway.updateRuntimeConfig((draft) => {
    draft.media.audio.models = structuredClone(models);
  });
  const { config } = gateway.getGatewayAdminConfig();
  config.media.audio.models.shift();
  gateway.saveGatewayAdminConfig(config);

  expect(gateway.getRuntimeConfig().media.audio.models).toMatchObject(
    models.slice(1),
  );
});

test.each<[string, (gateway: Awaited<ReturnType<typeof load>>) => void]>([
  [
    'removed by the gateway',
    (gateway) =>
      gateway.updateRuntimeConfig((draft) => {
        draft.email.accounts.shift();
      }),
  ],
  [
    'removed in the console',
    (gateway) => {
      const { config } = gateway.getGatewayAdminConfig();
      config.email.accounts.shift();
      gateway.saveGatewayAdminConfig(config);
    },
  ],
  [
    'sorted in the console',
    (gateway) => {
      const { config } = gateway.getGatewayAdminConfig();
      config.email.accounts.reverse();
      gateway.saveGatewayAdminConfig(config);
    },
  ],
  [
    'given to another agent',
    (gateway) =>
      gateway.updateRuntimeConfig((draft) => {
        draft.email.accounts[2].agentId = 'other';
      }),
  ],
])('the file keeps the password of each mailbox: %s', async (_name, change) => {
  const gateway = await load();
  change(gateway);

  const { accounts } = JSON.parse(gateway.readConfigFile()).email;
  expect(accounts.length).toBeGreaterThan(1);
  for (const { address, password } of accounts) {
    expect(password, address).toEqual(
      address === 'team@example.com'
        ? ref('TEAM_MAILBOX_PASSWORD')
        : `secret-${address.split('@')[0]}-mailbox`,
    );
  }
});

test('a marker in a setting is judged by the file as it is now', async () => {
  const gateway = await load();
  const file = JSON.parse(gateway.readConfigFile());
  file.mcpServers.files.env.KEY = 'secret-env-new';
  // Odd, but the owner's own value: it must not block other settings.
  file.imessage.password = '(hidden: odd';
  gateway.writeConfigFile(file);

  const files = gateway
    .getGatewayAdminMcp()
    .servers.find((server) => server.name === 'files');
  gateway.upsertGatewayAdminMcpServer({
    name: 'files',
    config: { ...files?.config, command: 'files-v2' },
  });

  const saved = gateway.getRuntimeConfig();
  expect(saved.mcpServers.files).toMatchObject({
    command: 'files-v2',
    env: { KEY: 'secret-env-new' },
  });
  expect(saved.imessage.password).toBe('(hidden: odd');
});

test('an MCP server can be edited or renamed without entering its secrets again', async () => {
  const gateway = await load();
  const remote = gateway
    .getGatewayAdminMcp()
    .servers.find((server) => server.name === 'remote');
  const config = {
    ...remote?.config,
    url: 'https://mcp.example.com/v2',
    headers: { ...remote?.config.headers, 'X-Team': 'red' },
  };
  gateway.upsertGatewayAdminMcpServer({ name: 'remote', config });
  gateway.upsertGatewayAdminMcpServer({ name: 'renamed', config });
  await gateway.command(
    'config',
    'set',
    'mcpServers.files.env',
    (await gateway.command('config', 'get', 'mcpServers.files.env'))
      .split('Value:')[1]
      .trim(),
  );

  const { mcpServers } = gateway.getRuntimeConfig();
  for (const name of ['remote', 'renamed']) {
    expect(mcpServers[name]).toMatchObject({
      url: 'https://mcp.example.com/v2',
      headers: { Authorization: 'Bearer secret-header', 'X-Team': 'red' },
    });
  }
  expect(mcpServers.files.env).toEqual({ KEY: 'secret-env' });
});

test('a marker only stands for a stored secret of the same setting', async () => {
  const gateway = await load();
  const before = gateway.readConfigFile();
  const { config } = gateway.getGatewayAdminConfig();

  const moved = structuredClone(config);
  moved.telegram.botToken = config.ops.webApiToken;
  expect(() => gateway.saveGatewayAdminConfig(moved)).toThrow(
    /telegram\.botToken: enter the value/,
  );
  expect(() =>
    gateway.upsertGatewayAdminMcpServer({
      name: 'files',
      config: {
        transport: 'stdio',
        command: 'files',
        env: { OTHER: '(hidden: mcpServers.files.env.OTHER)' },
      },
    }),
  ).toThrow(/mcpServers\.files\.env\.OTHER: enter the value/);
  const added = structuredClone(config);
  added.mcpServers.remote.headers = {
    Authorization: `Bearer ${config.mcpServers.remote.headers?.Authorization}`,
  };
  expect(() => gateway.saveGatewayAdminConfig(added)).toThrow(
    /headers\.Authorization: enter the value/,
  );
  expect(gateway.readConfigFile()).toBe(before);
});
