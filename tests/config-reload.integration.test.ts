/**
 * Integration test: Config loading, validation, and update cycle.
 *
 * Writes real config.json files to a temp directory, sets HYBRIDCLAW_DATA_DIR
 * to point there, and tests reloadRuntimeConfig / getRuntimeConfig /
 * updateRuntimeConfig with real filesystem I/O.
 *
 * The file watcher is intentionally disabled (HYBRIDCLAW_DISABLE_CONFIG_WATCHER=1)
 * because watcher-based tests are too flaky for CI.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

let tmpDir: string;
let configPath: string;
let originalDataDir: string | undefined;
let originalHome: string | undefined;
let originalWatcher: string | undefined;

type RuntimeConfigModule = typeof import('../src/config/runtime-config.js');
let configMod: RuntimeConfigModule;

function writeConfig(obj: unknown): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(obj, null, 2), 'utf-8');
}

function readConfigFromDisk(): unknown {
  return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
}

beforeAll(() => {
  originalDataDir = process.env.HYBRIDCLAW_DATA_DIR;
  originalHome = process.env.HOME;
  originalWatcher = process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER;
});

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-cfg-integration-'));
  configPath = path.join(tmpDir, 'config.json');

  process.env.HYBRIDCLAW_DATA_DIR = tmpDir;
  process.env.HOME = tmpDir;
  process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER = '1';

  vi.resetModules();
  configMod = await import('../src/config/runtime-config.js');
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // best-effort
  }
});

afterAll(() => {
  if (originalDataDir === undefined) delete process.env.HYBRIDCLAW_DATA_DIR;
  else process.env.HYBRIDCLAW_DATA_DIR = originalDataDir;
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalWatcher === undefined)
    delete process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER;
  else process.env.HYBRIDCLAW_DISABLE_CONFIG_WATCHER = originalWatcher;
});

describe('config reload integration', () => {
  it('reloadRuntimeConfig reads config.json and populates runtime values', () => {
    writeConfig({
      discord: { prefix: '!test' },
      ops: { healthPort: 7777 },
    });
    const cfg = configMod.reloadRuntimeConfig('test');
    expect(cfg.discord.prefix).toBe('!test');
    expect(cfg.ops.healthPort).toBe(7777);
  });

  it('populates the default console navigation config', () => {
    writeConfig({});

    const cfg = configMod.reloadRuntimeConfig('test');

    expect(cfg.ui.navigation).toEqual([
      { href: '/chat', icon: 'chat', label: 'Chat' },
      { href: '/admin/agents', icon: 'agents', label: 'Agents' },
      { href: '/admin', icon: 'admin', label: 'Admin' },
      {
        href: 'https://github.com/HybridAIOne/hybridclaw',
        image: '/icons/github.svg',
        label: 'GitHub',
      },
      { href: '/docs', icon: 'docs', label: 'Docs' },
    ]);
  });

  it('normalizes custom console navigation links', () => {
    writeConfig({
      ui: {
        navigation: [
          {
            label: ' Channels ',
            href: ' /admin/channels ',
            icon: 'admin',
          },
          {
            label: 'Cloud',
            href: 'https://hybridclaw.io/',
            image: ' /icons/cloud.svg ',
          },
          {
            label: 'Bad image',
            href: 'https://example.com',
            image: 'javascript:alert(1)',
          },
          { label: 'Bad scheme', href: 'javascript:alert(1)' },
          { label: '', href: '/admin' },
          { label: 'Relative', href: 'admin/channels' },
        ],
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');

    expect(cfg.ui.navigation).toEqual([
      { href: '/admin/channels', icon: 'admin', label: 'Channels' },
      {
        href: 'https://hybridclaw.io/',
        image: '/icons/cloud.svg',
        label: 'Cloud',
      },
      { href: 'https://example.com/', label: 'Bad image' },
    ]);
  });

  it('rewrites stored navigation still pointing at the legacy agents path', () => {
    writeConfig({
      ui: {
        navigation: [{ label: 'Agents', href: '/agents', icon: 'agents' }],
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');

    expect(cfg.ui.navigation).toEqual([
      { href: '/admin/agents', icon: 'agents', label: 'Agents' },
    ]);
  });

  it('keeps an explicitly empty console navigation list', () => {
    writeConfig({
      ui: {
        navigation: [],
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');

    expect(cfg.ui.navigation).toEqual([]);
  });

  it('reloadRuntimeConfig accepts SearXNG bearer SecretRefs', () => {
    writeConfig({
      web: {
        search: {
          searxngBaseUrl: 'https://search.tenant.example',
          searxngBearerTokenRef: {
            source: 'store',
            id: 'SEARXNG_BEARER_TOKEN',
          },
        },
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');
    expect(cfg.web.search.searxngBaseUrl).toBe('https://search.tenant.example');
    expect(cfg.web.search.searxngBearerTokenRef).toEqual({
      source: 'store',
      id: 'SEARXNG_BEARER_TOKEN',
    });
  });

  it('reloadRuntimeConfig accepts per-agent SearXNG bearer SecretRefs', () => {
    writeConfig({
      agents: {
        list: [
          {
            id: 'research',
            webSearch: {
              searxngBaseUrl: 'https://search.research.example',
              searxngBearerTokenRef: {
                source: 'store',
                id: 'RESEARCH_SEARXNG_BEARER_TOKEN',
              },
            },
          },
        ],
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');
    expect(
      cfg.agents.list?.find((agent) => agent.id === 'research'),
    ).toMatchObject({
      webSearch: {
        searxngBaseUrl: 'https://search.research.example',
        searxngBearerTokenRef: {
          source: 'store',
          id: 'RESEARCH_SEARXNG_BEARER_TOKEN',
        },
      },
    });
  });

  it('reloadRuntimeConfig rejects plaintext SearXNG bearer tokens', () => {
    writeConfig({
      web: {
        search: {
          searxngBearerTokenRef: 'plain-token',
        },
      },
    });

    expect(() => configMod.reloadRuntimeConfig('test')).toThrow(
      'web.search.searxngBearerTokenRef must use a store SecretRef',
    );
  });

  it('reloadRuntimeConfig rejects plaintext per-agent SearXNG bearer tokens', () => {
    writeConfig({
      agents: {
        list: [
          {
            id: 'research',
            webSearch: {
              searxngBearerTokenRef: 'plain-token',
            },
          },
        ],
      },
    });

    expect(() => configMod.reloadRuntimeConfig('test')).toThrow(
      'agents.list[].webSearch.searxngBearerTokenRef must use a store SecretRef',
    );
  });

  it('reloadRuntimeConfig does not enable a plugin from retired browser settings', () => {
    writeConfig({
      browser: {
        provider: 'camofox',
        camofox: {
          profileRoot: '',
          headed: true,
          launchOptions: { os: ['linux'], block_webrtc: true },
        },
        macCua: { browser: 'safari', driverArgs: [] },
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');
    expect(cfg.browser).toEqual({
      provider: 'camofox',
      allowPrivateNetwork: false,
      local: { profileRoot: '', headed: false },
    });
    expect(cfg.plugins.list).toEqual([]);
  });

  it('reloadRuntimeConfig normalizes trajectory retention policy', () => {
    writeConfig({
      adaptiveSkills: {
        cv: {
          retentionDays: '45',
          renderThrottleMs: -1,
          batchDebounceMs: '1500',
          narrationDailyBudgetUsd: '0.0025',
        },
        trajectoryCapture: {
          retentionDays: 90,
          retentionDaysByTenant: {
            writer: '30',
            reviewer: -5,
            invalid: 'not-a-number',
          },
        },
      },
      auxiliaryModels: {
        cv_narration: {
          provider: 'openrouter',
          model: 'openai/gpt-5-nano',
          maxTokens: '500',
        },
        session_title: {
          provider: 'disabled',
          model: 'openrouter/openai/gpt-5-nano',
          maxTokens: '80',
        },
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');
    expect(cfg.adaptiveSkills.cv).toEqual({
      retentionDays: 45,
      renderThrottleMs: 0,
      batchDebounceMs: 1500,
      narrationDailyBudgetUsd: 0.0025,
    });
    expect(cfg.auxiliaryModels.cv_narration).toEqual({
      provider: 'openrouter',
      model: 'openai/gpt-5-nano',
      maxTokens: 500,
    });
    expect(cfg.auxiliaryModels.session_title).toEqual({
      provider: 'disabled',
      model: 'openrouter/openai/gpt-5-nano',
      maxTokens: 80,
    });
    expect(cfg.adaptiveSkills.trajectoryCapture.retentionDays).toBe(90);
    expect(cfg.adaptiveSkills.trajectoryCapture.retentionDaysByTenant).toEqual({
      writer: 30,
      reviewer: 0,
      invalid: 90,
    });
  });

  it('missing config.json yields default config after ensureRuntimeConfigFile', () => {
    // Remove any config.json that ensureRuntimeConfigFile may have seeded.
    if (fs.existsSync(configPath)) fs.unlinkSync(configPath);

    configMod.ensureRuntimeConfigFile();

    // A default config file should have been written.
    expect(fs.existsSync(configPath)).toBe(true);

    const cfg = configMod.getRuntimeConfig();
    // Default healthPort should be the standard default (9090).
    expect(cfg.ops.healthPort).toBe(9090);
    expect(cfg.container.persistBashState).toBe(true);
  });

  it('invalid JSON in config.json throws descriptive error', () => {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, '{ not valid json !!!', 'utf-8');

    expect(() => configMod.reloadRuntimeConfig('test')).toThrow();
  });

  it.each([
    ['invalid JSON', '{ "telegram": { "allowFrom": ["42"] }, }'],
    [
      'a missing secret',
      JSON.stringify({
        telegram: {
          enabled: true,
          botToken: { source: 'store', id: 'TELEGRAM_BOT_TOKEN' },
        },
      }),
    ],
    [
      'an invalid value',
      JSON.stringify({
        telegram: { allowFrom: ['42'], botToken: { source: 'unknown' } },
      }),
    ],
  ])(
    'a settings change leaves a config with %s as it is',
    async (_name, raw) => {
      fs.writeFileSync(configPath, raw, 'utf-8');
      vi.resetModules();
      const config = await import('../src/config/runtime-config.js');
      expect(config.getRuntimeConfigLoadError()).not.toBeNull();

      expect(() =>
        config.updateRuntimeConfig((draft) => {
          draft.ops.logLevel = 'debug';
        }),
      ).toThrow(configPath);
      expect(() =>
        config.setRuntimeConfigSecretInput('telegram.botToken', ''),
      ).toThrow(configPath);
      const { setPluginEnabled } = await import(
        '../src/plugins/plugin-config.js'
      );
      await expect(setPluginEnabled('demo-plugin', false)).rejects.toThrow(
        configPath,
      );
      expect(fs.readFileSync(configPath, 'utf-8')).toBe(raw);
    },
  );

  it.each([
    [
      'slack',
      { SLACK_BOT_TOKEN: 'test-bot', SLACK_APP_TOKEN: 'test-app' },
      { slack: { enabled: true } },
    ],
    [
      'msteams',
      { MSTEAMS_APP_PASSWORD: 'test-password' },
      { msteams: { enabled: true, appId: 'app', tenantId: 'tenant' } },
    ],
    [
      'local',
      { VLLM_API_KEY: 'test-key' },
      {
        local: {
          backends: {
            vllm: {
              enabled: true,
              apiKey: { source: 'store', id: 'VLLM_API_KEY' },
            },
          },
        },
      },
    ],
  ])(
    'auth logout %s leaves a config that still loads, or changes nothing',
    async (channel, secrets, settings) => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const store = await import('../src/security/runtime-secrets.js');
      const { handleAuthCommand } = await import('../src/cli/auth-command.js');
      const names = Object.keys(secrets);
      const stored = () =>
        names.map((name) => store.readStoredRuntimeSecret(name));
      store.saveRuntimeSecrets(secrets);

      const broken = `${JSON.stringify(settings)},`;
      fs.writeFileSync(configPath, broken, 'utf-8');
      await expect(handleAuthCommand(['logout', channel])).rejects.toThrow(
        configPath,
      );
      expect(fs.readFileSync(configPath, 'utf-8')).toBe(broken);
      expect(stored()).toEqual(Object.values(secrets));

      writeConfig({ ...settings, ops: { logLevel: 'debug' } });
      await handleAuthCommand(['logout', channel]);
      expect(stored()).toEqual(names.map(() => null));
      expect(configMod.reloadRuntimeConfig('test').ops.logLevel).toBe('debug');
      vi.restoreAllMocks();
    },
  );

  it('updateRuntimeConfig writes changes atomically', () => {
    // Ensure a base config exists.
    configMod.ensureRuntimeConfigFile();

    configMod.updateRuntimeConfig((draft) => {
      draft.discord.prefix = '!!updated';
    });

    // Verify the change persisted to disk.
    const diskConfig = readConfigFromDisk() as {
      discord?: { prefix?: string };
    };
    expect(diskConfig.discord?.prefix).toBe('!!updated');

    // And is reflected in the in-memory config.
    expect(configMod.getRuntimeConfig().discord.prefix).toBe('!!updated');
  });

  it('config with unknown keys is accepted (forward-compatible)', () => {
    writeConfig({
      unknownFutureKey: 'hello',
      discord: { prefix: '!forward' },
    });

    const cfg = configMod.reloadRuntimeConfig('test');
    expect(cfg.discord.prefix).toBe('!forward');
    // Should not throw — unknown keys are silently ignored.
  });

  it('config with invalid types falls back to defaults', () => {
    writeConfig({
      ops: { healthPort: 'abc' },
    });

    const cfg = configMod.reloadRuntimeConfig('test');
    // Invalid port string should fall back to default (9090).
    expect(cfg.ops.healthPort).toBe(9090);
  });

  it('normalizes persisted logging flags', () => {
    writeConfig({
      ops: {
        logLevel: 'debug',
        logRequests: true,
        debugModelResponses: true,
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');
    expect(cfg.ops.logLevel).toBe('debug');
    expect(cfg.ops.logRequests).toBe(true);
    expect(cfg.ops.debugModelResponses).toBe(true);
  });

  it('reloadRuntimeConfig accepts container.persistBashState=false', () => {
    writeConfig({
      container: { persistBashState: false },
    });

    const cfg = configMod.reloadRuntimeConfig('test');
    expect(cfg.container.persistBashState).toBe(false);
  });

  it('normalizes per-agent escalation targets', () => {
    writeConfig({
      agents: {
        defaultAgentId: 'writer',
        list: [
          {
            id: 'writer',
            escalationTarget: {
              channel: ' slack:COPS ',
              recipient: ' ops-lead ',
            },
          },
          {
            id: 'ignored-target',
            escalationTarget: {
              channel: 'slack:COPS',
              recipient: '',
            },
          },
        ],
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');

    const writer = cfg.agents.list?.find((agent) => agent.id === 'writer');
    const ignoredTarget = cfg.agents.list?.find(
      (agent) => agent.id === 'ignored-target',
    );
    expect(writer?.escalationTarget).toEqual({
      channel: 'slack:COPS',
      recipient: 'ops-lead',
    });
    expect(ignoredTarget?.escalationTarget).toBeUndefined();
  });

  it('normalizes per-agent skill autonomy rules', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeConfig({
      skills: {
        autonomy: {
          defaultLevel: 'low-stakes-autonomous',
          rules: [
            'not-a-rule',
            {
              agentId: ' writer ',
              skillName: ' docs ',
              level: 'full-autonomous',
            },
            {
              agentId: 'writer',
              skillName: 'email',
              level: 'confirm-each',
            },
            {
              agentId: '',
              skillName: 'ignored',
              level: 'full-autonomous',
            },
            {
              agentId: 'writer',
              skillName: 'bad-level',
              level: 'unsupported',
            },
          ],
        },
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');

    expect(cfg.skills.autonomy).toEqual({
      defaultLevel: 'low-stakes-autonomous',
      rules: [
        {
          agentId: 'writer',
          skillName: 'bad-level',
          level: 'low-stakes-autonomous',
        },
        {
          agentId: 'writer',
          skillName: 'docs',
          level: 'full-autonomous',
        },
        {
          agentId: 'writer',
          skillName: 'email',
          level: 'confirm-each',
        },
      ],
    });
    expect(warnSpy).toHaveBeenCalledWith(
      '[runtime-config] skipping skills.autonomy rule: expected an object',
    );
    expect(warnSpy).toHaveBeenCalledWith(
      '[runtime-config] skipping skills.autonomy rule with empty agentId or skillName',
    );
    expect(warnSpy).toHaveBeenCalledWith(
      '[runtime-config] invalid skills.autonomy level "unsupported" for agentId "writer" and skillName "bad-level"; using default "low-stakes-autonomous"',
    );
    warnSpy.mockRestore();
  });

  it('keeps autonomy rules distinct when ids contain null bytes', () => {
    writeConfig({
      skills: {
        autonomy: {
          rules: [
            {
              agentId: 'team\u0000alpha',
              skillName: 'docs',
              level: 'full-autonomous',
            },
            {
              agentId: 'team',
              skillName: 'alpha\u0000docs',
              level: 'low-stakes-autonomous',
            },
          ],
        },
      },
    });

    const cfg = configMod.reloadRuntimeConfig('test');
    expect(cfg.skills.autonomy.rules).toEqual(
      expect.arrayContaining([
        {
          agentId: 'team\u0000alpha',
          skillName: 'docs',
          level: 'full-autonomous',
        },
        {
          agentId: 'team',
          skillName: 'alpha\u0000docs',
          level: 'low-stakes-autonomous',
        },
      ]),
    );
    expect(cfg.skills.autonomy.rules).toHaveLength(2);
  });

  it('nested config updates do not clobber sibling keys', () => {
    configMod.ensureRuntimeConfigFile();

    configMod.updateRuntimeConfig((draft) => {
      draft.discord.prefix = '!first';
    });

    configMod.updateRuntimeConfig((draft) => {
      draft.discord.textChunkLimit = 1500;
    });

    const cfg = configMod.getRuntimeConfig();
    // The prefix update from the first call should still be present.
    expect(cfg.discord.prefix).toBe('!first');
    expect(cfg.discord.textChunkLimit).toBe(1500);
  });
});
