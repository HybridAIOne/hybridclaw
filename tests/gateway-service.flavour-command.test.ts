import fs from 'node:fs';
import path from 'node:path';

import { expect, test, vi } from 'vitest';

import { setupGatewayTest } from './helpers/gateway-test-setup.js';

// What HybridAI's /v1/models offers; no network in tests.
const offered = vi.hoisted(() => ({ models: [] as string[] }));
vi.mock('../src/providers/hybridai-discovery.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDiscoveredHybridAIModelNames: () => offered.models,
}));
vi.mock('../src/providers/model-catalog.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  refreshAvailableModelCatalogs: async () => ({}),
}));

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-gateway-flavour-command-',
});

async function load() {
  setupHome();
  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );
  const { resolveTextChannelSlashCommands } = await import(
    '../src/gateway/text-channel-commands.ts'
  );
  const { getOrCreateSession, updateSessionModel } = await import(
    '../src/memory/sessions.ts'
  );
  const { resolveAgentForRequest } = await import(
    '../src/agents/agent-registry.ts'
  );
  initDatabase({ quiet: true });

  const sessionId = 'app-flavour';
  const session = () => getOrCreateSession(sessionId, null, 'web');
  // As a web chat turn arrives: parsed from the text, then dispatched.
  const send = async (text: string) => {
    const parsed = resolveTextChannelSlashCommands(text);
    expect(parsed).not.toBeNull();
    const result = await handleGatewayCommand({
      sessionId,
      guildId: null,
      channelId: 'web',
      args: parsed?.[0] ?? [],
      userId: 'user_a',
    });
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(result.text);
    } catch {}
    return { kind: result.kind, text: result.text, json };
  };
  // The model a chat turn or scheduled task of the agent would use.
  const effectiveModel = () =>
    resolveAgentForRequest({ session: session() }).model;
  return { send, session, effectiveModel, updateSessionModel, sessionId };
}

test('an app switches the agent between model flavours', async () => {
  const { send, effectiveModel, updateSessionModel, sessionId, session } =
    await load();
  offered.models = [
    'hybridai/gpt-6-luna',
    'hybridai/gpt-6.1-sol',
    'hybridai/anthropic/claude-opus-5-5',
    'hybridai/mistral/mistral-large-latest',
    'hybridai/mistral/mistral-5-flash',
  ];

  // The runtime's default model is no flavour: a flavour names the model it runs.
  expect((await send('/flavour --json')).json).toEqual({
    version: 1,
    flavour: null,
    model: 'gpt-6-luna',
    available: ['openai', 'anthropic', 'mistral', 'eu'],
  });
  expect((await send('/flavour set openai --json')).json).toMatchObject({
    flavour: 'openai',
    model: 'hybridai/gpt-6.1-sol',
  });

  // A model pinned in this chat would win over the agent's; setting a flavour
  // clears it so the chat follows right away.
  session();
  updateSessionModel(sessionId, 'hybridai/gpt-5.6-sol');
  expect((await send('/flavour set eu --json')).json).toMatchObject({
    flavour: 'eu',
    model: 'hybridai/mistral/mistral-5-flash',
  });
  expect(effectiveModel()).toBe('hybridai/melious/glm-5.3-flash');

  await send('/flavour set Anthropic --json');
  expect(effectiveModel()).toBe('hybridai/anthropic/claude-opus-5-5');

  await send('/flavour set mistral --json');
  expect(effectiveModel()).toBe('hybridai/mistral/mistral-large-latest');
});

test('a flavour HybridAI does not offer yet is refused and the agent stays', async () => {
  const { send, effectiveModel } = await load();
  offered.models = [
    'hybridai/gpt-6.1-sol',
    'hybridai/anthropic/claude-opus-5-5',
  ];

  expect((await send('/flavour --json')).json).toMatchObject({
    available: ['openai', 'anthropic'],
  });
  const refused = await send('/flavour set eu --json');
  expect(refused.kind).toBe('error');
  expect(effectiveModel()).toBe('gpt-6-luna');

  expect((await send('/flavour set gemini')).kind).toBe('error');
});

const CHAT_MODEL_COMMANDS = [
  '/flavour set anthropic',
  '/agent model hybridai/anthropic/claude-opus-5-5',
];

// An activated agent has an entry in config.json that names its model.
async function loadAgentWithConfigEntry() {
  const loaded = await load();
  offered.models = [
    'hybridai/gpt-6.1-sol',
    'hybridai/anthropic/claude-opus-5-5',
  ];
  const { getRuntimeConfig, runtimeConfigPath, updateRuntimeConfig } =
    await import('../src/config/runtime-config.ts');
  const { initAgentRegistry } = await import('../src/agents/agent-registry.ts');
  // A gateway restart or a CLI run syncs the registry from config.json.
  const syncRegistry = () => initAgentRegistry(getRuntimeConfig().agents);
  updateRuntimeConfig((draft) => {
    draft.agents.list = [{ id: 'main', model: 'hybridai/gpt-6.1-sol' }];
  });
  syncRegistry();
  expect(loaded.effectiveModel()).toBe('hybridai/gpt-6.1-sol');
  return { ...loaded, syncRegistry, configPath: runtimeConfigPath() };
}

test.each(CHAT_MODEL_COMMANDS)(
  "a model chosen in chat outlives the agent's config entry (%s)",
  async (command) => {
    const { send, effectiveModel, syncRegistry, configPath } =
      await loadAgentWithConfigEntry();

    expect((await send(command)).kind).not.toBe('error');
    syncRegistry();

    expect(effectiveModel()).toBe('hybridai/anthropic/claude-opus-5-5');
    expect(
      JSON.parse(fs.readFileSync(configPath, 'utf-8')).agents.list,
    ).toEqual([{ id: 'main', model: 'hybridai/anthropic/claude-opus-5-5' }]);
  },
);

test.skipIf(process.getuid?.() === 0).each(CHAT_MODEL_COMMANDS)(
  'a model that cannot be written to config.json is not kept (%s)',
  async (command) => {
    const { send, effectiveModel, configPath } =
      await loadAgentWithConfigEntry();

    const configDir = path.dirname(configPath);
    fs.chmodSync(configDir, 0o555);
    try {
      await expect(send(command)).rejects.toThrow();
    } finally {
      fs.chmodSync(configDir, 0o755);
    }

    expect(effectiveModel()).toBe('hybridai/gpt-6.1-sol');
  },
);
