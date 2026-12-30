import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeConfig } from '../src/config/runtime-config.ts';

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_DISABLE_CONFIG_WATCHER =
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER;

function makeTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hybridclaw-config-models-'));
}

function writeRuntimeConfig(
  homeDir: string,
  mutator?: (config: RuntimeConfig) => void,
): void {
  const configPath = path.join(homeDir, '.hybridclaw', 'config.json');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const config = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'config.example.json'), 'utf-8'),
  ) as RuntimeConfig;
  config.ops.dbPath = path.join(
    homeDir,
    '.hybridclaw',
    'data',
    'hybridclaw.db',
  );
  mutator?.(config);
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf-8');
}

async function importFreshConfig(homeDir: string) {
  process.env.HOME = homeDir;
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER = '1';
  vi.resetModules();
  return import('../src/config/config.ts');
}

const ORIGINAL_DISCORD_REPLY_STYLE = process.env.DISCORD_REPLY_STYLE;

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  if (ORIGINAL_HOME === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = ORIGINAL_HOME;
  }
  if (ORIGINAL_DISABLE_CONFIG_WATCHER === undefined) {
    delete process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER;
  } else {
    process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER =
      ORIGINAL_DISABLE_CONFIG_WATCHER;
  }
  if (ORIGINAL_DISCORD_REPLY_STYLE === undefined) {
    delete process.env.DISCORD_REPLY_STYLE;
  } else {
    process.env.DISCORD_REPLY_STYLE = ORIGINAL_DISCORD_REPLY_STYLE;
  }
});

describe('env var overrides', () => {
  it('normalizes DISCORD_REPLY_STYLE and overrides config.json', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.discord.replyStyle = 'top-level';
    });
    process.env.DISCORD_REPLY_STYLE = ' THREAD ';
    const config = await importFreshConfig(homeDir);
    expect(config.DISCORD_REPLY_STYLE).toBe('thread');
  });

  it('ignores an invalid DISCORD_REPLY_STYLE override', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.discord.replyStyle = 'thread';
    });
    process.env.DISCORD_REPLY_STYLE = 'sideways';
    const config = await importFreshConfig(homeDir);
    expect(config.DISCORD_REPLY_STYLE).toBe('thread');
  });
});

describe('configured model catalog', () => {
  it('uses Luna as the example HybridAI default model', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir);

    const config = await importFreshConfig(homeDir);
    const snapshot = config.getConfigSnapshot();

    expect(snapshot.hybridai.defaultModel).toBe('gpt-6-luna');
  });

  it('defaults the onboarding model override to empty', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir);

    const config = await importFreshConfig(homeDir);
    const snapshot = config.getConfigSnapshot();

    expect(config.HYBRIDAI_ONBOARDING_MODEL).toBe('');
    expect(snapshot.hybridai.onboardingModel).toBe('');
  });

  it('preserves a configured onboarding model override', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.hybridai.onboardingModel = 'gpt-5.5';
    });

    const config = await importFreshConfig(homeDir);
    const snapshot = config.getConfigSnapshot();

    expect(config.HYBRIDAI_ONBOARDING_MODEL).toBe('gpt-5.5');
    expect(snapshot.hybridai.onboardingModel).toBe('gpt-5.5');
  });

  it('preserves provider model lists in the runtime config snapshot', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.hybridai.models = ['gpt-5-nano', 'shared-model', 'gpt-5'];
      config.openrouter.enabled = true;
      config.openrouter.models = [
        'shared-model',
        'openrouter/anthropic/claude-sonnet-4',
      ];
      config.mistral.enabled = true;
      config.mistral.models = ['shared-model', 'mistral/mistral-large-latest'];
      config.huggingface.enabled = true;
      config.huggingface.models = [
        'shared-model',
        'huggingface/meta-llama/Llama-3.1-8B-Instruct',
      ];
    });

    const config = await importFreshConfig(homeDir);
    const snapshot = config.getConfigSnapshot();

    expect(snapshot.hybridai.models).toEqual([
      'gpt-5-nano',
      'shared-model',
      'gpt-5',
    ]);
    expect(config.OPENROUTER_ENABLED).toBe(true);
    expect(snapshot.openrouter.models).toEqual([
      'shared-model',
      'openrouter/anthropic/claude-sonnet-4',
    ]);
    expect(config.MISTRAL_ENABLED).toBe(true);
    expect(snapshot.mistral.models).toEqual([
      'shared-model',
      'mistral/mistral-large-latest',
    ]);
    expect(config.HUGGINGFACE_ENABLED).toBe(true);
    expect(snapshot.huggingface.models).toEqual([
      'shared-model',
      'huggingface/meta-llama/Llama-3.1-8B-Instruct',
    ]);
  });

  it('deep-clones exported mutable runtime objects', async () => {
    const homeDir = makeTempHome();
    writeRuntimeConfig(homeDir, (config) => {
      config.discord.humanDelay = {
        mode: 'custom',
        minMs: 1200,
        maxMs: 3400,
      };
      config.discord.guilds = {
        guildA: {
          defaultMode: 'mention',
          channels: {
            channelA: {
              mode: 'free',
              humanDelay: {
                mode: 'natural',
                minMs: 500,
                maxMs: 1500,
              },
            },
          },
        },
      };
      config.mcpServers = {
        filesystem: {
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/demo'],
          enabled: true,
        },
      };
    });

    const config = await importFreshConfig(homeDir);
    config.DISCORD_HUMAN_DELAY.minMs = 9999;
    config.DISCORD_GUILDS.guildA.channels.channelA.mode = 'off';
    config.MCP_SERVERS.filesystem?.args?.push('--mutated');

    const snapshot = config.getConfigSnapshot();

    expect(snapshot.discord.humanDelay.minMs).toBe(1200);
    expect(snapshot.discord.guilds.guildA.channels.channelA.mode).toBe('free');
    expect(snapshot.mcpServers.filesystem?.args).toEqual([
      '-y',
      '@modelcontextprotocol/server-filesystem',
      '/tmp/demo',
    ]);
  });
});
