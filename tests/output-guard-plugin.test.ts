import fs from 'node:fs';
import path from 'node:path';

import { afterEach, expect, onTestFinished, test, vi } from 'vitest';

import type { RuntimeConfig } from '../src/config/runtime-config.js';
import type {
  PluginOutputGuardContext,
  PluginOutputGuardOutcome,
} from '../src/plugins/plugin-types.js';
import { useTempDir } from './test-utils.ts';

vi.mock('../src/providers/auxiliary.js', () => ({
  callAuxiliaryModel: vi.fn(async () => ({
    provider: 'hybridai',
    model: 'test-output-guard-classifier',
    content: JSON.stringify({
      verdict: 'compliant',
      reasons: [],
      severity: 'low',
    }),
  })),
}));

const makeTempDir = useTempDir();

function loadRuntimeConfig(): RuntimeConfig {
  return JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'config.example.json'), 'utf-8'),
  ) as RuntimeConfig;
}

function installBundledPlugin(cwd: string): void {
  const sourceDir = path.join(process.cwd(), 'plugins', 'output-guard');
  const targetDir = path.join(cwd, '.hybridclaw', 'plugins', 'output-guard');
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  fs.cpSync(sourceDir, targetDir, { recursive: true });
}

const baseGuardContext: Omit<PluginOutputGuardContext, 'resultText'> = {
  sessionId: 'session-1',
  userId: 'user-1',
  agentId: 'main',
  channelId: 'web',
  userContent: 'Tell me about the launch.',
};

const launchReply = {
  ...baseGuardContext,
  resultText: 'The launch is on Tuesday.',
};

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('output-guard rules detect banned phrases, banned patterns, and missing required phrases', async () => {
  const { buildPolicyBrief, resolveOutputGuardConfig } = await import(
    '../plugins/output-guard/src/config.js'
  );
  const { detectRuleViolations } = await import(
    '../plugins/output-guard/src/rules.js'
  );

  const config = resolveOutputGuardConfig(
    {
      mode: 'block',
      doList: ['Use concrete examples'],
      dontList: ['Use hype'],
      bannedPhrases: ['Synergy'],
      bannedPatterns: ['/\\bguarantee[sd]?\\b/i'],
      requirePhrases: ['Best regards'],
    },
    { cwd: process.cwd(), homeDir: process.cwd() },
    {
      warn: () => {},
      info: () => {},
      debug: () => {},
      error: () => {},
    } as never,
  );

  const nonCompliant = detectRuleViolations(
    'We deliver synergy. We guarantee zero downtime.',
    config.defaultProfile,
  );
  expect(nonCompliant.map((entry) => entry.kind).sort()).toEqual([
    'banned_pattern',
    'banned_phrase',
    'missing_required',
  ]);
  expect(buildPolicyBrief(config.defaultProfile)).toContain(
    'Do:\n- Use concrete examples',
  );
  expect(buildPolicyBrief(config.defaultProfile)).toContain(
    "Don't:\n- Use hype",
  );

  const compliant = detectRuleViolations(
    'Thanks for reaching out — we will follow up Tuesday.\n\nBest regards',
    config.defaultProfile,
  );
  expect(compliant).toEqual([]);
});

test('output-guard profile config ignores malformed arrays and labels warnings', async () => {
  const { resolveOutputGuardConfig } = await import(
    '../plugins/output-guard/src/config.js'
  );
  const logger = {
    warn: vi.fn(),
    info: () => {},
    debug: () => {},
    error: () => {},
  };

  const config = resolveOutputGuardConfig(
    {
      bannedPatterns: ['/['],
      profiles: {
        support: {
          policyFile: 'missing-policy.md',
          bannedPatterns: ['/[also-bad'],
        },
      },
      channelProfiles: {
        ' ': 'support',
        'email:support@example.com': 'support',
        'slack:C123': null,
        'slack:C404': 'missing-profile',
      },
    },
    { cwd: process.cwd(), homeDir: process.cwd() },
    logger as never,
  );

  expect(config.channelProfiles).toEqual({
    'email:support@example.com': 'support',
    'slack:C404': 'missing-profile',
  });
  expect(config.profiles.support.policyBrief).toBe('');
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ profileId: 'support' }),
    'output-guard: policyFile not readable; ignoring',
  );
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ profileId: 'default' }),
    'output-guard config issue',
  );
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ profileId: 'support' }),
    'output-guard config issue',
  );
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ channelId: ' ' }),
    'output-guard: channelProfiles entry is invalid; ignoring',
  );
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ channelId: 'slack:C123', profileId: null }),
    'output-guard: channelProfiles entry is invalid; ignoring',
  );
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({
      channelId: 'slack:C404',
      profileId: 'missing-profile',
    }),
    'output-guard: channelProfiles references unknown profile; will fall back to default',
  );

  const arrayConfig = resolveOutputGuardConfig(
    {
      profiles: [{ bannedPhrases: ['array-profile'] }],
      channelProfiles: ['array-channel'],
    },
    { cwd: process.cwd(), homeDir: process.cwd() },
    logger as never,
  );

  expect(arrayConfig.profiles).toEqual({});
  expect(arrayConfig.channelProfiles).toEqual({});
});

async function loadBundledGuard(pluginConfig: Record<string, unknown>) {
  const homeDir = makeTempDir('hybridclaw-output-guard-home-');
  const cwd = makeTempDir('hybridclaw-output-guard-project-');

  const config = loadRuntimeConfig();
  config.plugins.list = [
    { id: 'output-guard', enabled: true, config: pluginConfig },
  ];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const { callAuxiliaryModel } = await import('../src/providers/auxiliary.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => config,
  });

  onTestFinished(() => manager.shutdown());
  await manager.ensureInitialized();
  return { manager, callAuxiliaryModel: vi.mocked(callAuxiliaryModel) };
}

test('output-guard plugin registers post-receive middleware via PluginManager', async () => {
  const { manager } = await loadBundledGuard({
    mode: 'block',
    bannedPhrases: ['stupid'],
  });

  expect(manager.hasMiddleware('post_receive')).toBe(true);
  expect(manager.hasOutputGuards()).toBe(true);
  expect(manager.getLoadedPlugins()).toEqual([
    expect.objectContaining({
      id: 'output-guard',
      enabled: true,
      status: 'loaded',
      candidate: expect.objectContaining({
        source: 'bundled',
      }),
    }),
  ]);
});

test('configured bundled output guard applies without local plugin install', async () => {
  const { manager, callAuxiliaryModel } = await loadBundledGuard({
    mode: 'block',
    bannedPhrases: ['stupid'],
  });

  expect(manager.getLoadedPlugins()).toEqual([
    expect.objectContaining({
      id: 'output-guard',
      status: 'loaded',
      candidate: expect.objectContaining({
        source: 'bundled',
      }),
    }),
  ]);

  const outcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    resultText: 'That is a stupid response.',
  });

  expect(outcome.blocked).toBe(true);
  expect(callAuxiliaryModel).toHaveBeenCalledTimes(1);
  expect(outcome.resultText).toBe(
    'Output guard violations: banned phrases: "stupid"',
  );
  expect(outcome.events).toEqual([
    expect.objectContaining({
      pluginId: 'output-guard',
      guardId: 'output-guard',
      action: 'block',
    }),
  ]);
});

test.each([
  ['empty default', {}],
  [
    'blank guidance and rules',
    {
      policy: '   ',
      doList: [''],
      dontList: ['\t'],
      bannedPhrases: [' '],
      bannedPatterns: ['\n'],
      requirePhrases: [''],
      failureMode: 'block',
      classifier: { provider: 'auxiliary' },
    },
  ],
  [
    'empty channel profile overriding a default rule',
    {
      bannedPhrases: ['launch'],
      profiles: { plain: {} },
      channelProfiles: { web: 'plain' },
    },
  ],
] as const)('output guard makes no model calls for %s', async (_, config) => {
  const { manager, callAuxiliaryModel } = await loadBundledGuard(config);
  const outcome = await manager.applyOutputGuards(launchReply);

  expect(callAuxiliaryModel).not.toHaveBeenCalled();
  expect(outcome).toMatchObject({
    blocked: false,
    resultText: launchReply.resultText,
    events: [{ action: 'allow' }],
  });
});

test('output guard rewrites only the channel with a nonempty policy file', async () => {
  const dir = makeTempDir();
  const blank = path.join(dir, 'blank.md');
  const brief = path.join(dir, 'brief.md');
  fs.writeFileSync(blank, ' \n');
  fs.writeFileSync(brief, 'Use sentence fragments.');
  const { manager, callAuxiliaryModel } = await loadBundledGuard({
    policyFile: blank,
    profiles: { support: { policyFile: brief } },
    channelProfiles: { email: 'support' },
    failureMode: 'block',
  });
  const model = { provider: 'hybridai', model: 'test-model' } as const;
  callAuxiliaryModel
    .mockResolvedValueOnce({ ...model, content: '{"verdict":"non_compliant"}' })
    .mockResolvedValueOnce({ ...model, content: 'Tuesday launch.' });

  const plain = await manager.applyOutputGuards(launchReply);
  expect(plain.resultText).toBe(launchReply.resultText);
  expect(callAuxiliaryModel).not.toHaveBeenCalled();
  const support = await manager.applyOutputGuards({
    ...launchReply,
    channelId: 'email',
  });
  expect(support.resultText).toBe('Tuesday launch.');
  expect(callAuxiliaryModel).toHaveBeenCalledTimes(2);
});

test.each([
  ['policy', { policy: 'Use plain language.' }],
  ['do list', { doList: ['Use short sentences.'] }],
  ['don’t list', { dontList: ['Use jargon.'] }],
  ['phrase rule', { bannedPhrases: ['delay'] }],
  ['pattern rule', { bannedPatterns: ['/delay/i'] }],
  ['required phrase', { requirePhrases: ['Tuesday'] }],
] as const)(
  'output guard calls the classifier once for a standalone %s',
  async (_, config) => {
    const { manager, callAuxiliaryModel } = await loadBundledGuard(config);
    const outcome = await manager.applyOutputGuards(launchReply);
    expect(callAuxiliaryModel).toHaveBeenCalledTimes(1);
    expect(outcome.blocked).toBe(false);
  },
);

test.each([
  ['block', 'unreadable file', { policyFile: 'missing.md' }],
  ['block', 'invalid pattern', { bannedPatterns: ['['] }],
  ['allow', 'unreadable file', { policyFile: 'missing.md' }],
] as const)(
  'output guard respects failureMode=%s for a channel with an %s',
  async (failureMode, _, profile) => {
    const { manager, callAuxiliaryModel } = await loadBundledGuard({
      failureMode,
      profiles: { support: profile },
      channelProfiles: { email: 'support' },
    });
    expect((await manager.applyOutputGuards(launchReply)).blocked).toBe(false);
    const outcome = await manager.applyOutputGuards({
      ...launchReply,
      channelId: 'email',
    });
    expect(outcome.blocked).toBe(failureMode === 'block');
    expect(callAuxiliaryModel).not.toHaveBeenCalled();
  },
);

test('output guard enforces valid patterns when the classifier fails', async () => {
  const { manager, callAuxiliaryModel } = await loadBundledGuard({
    mode: 'block',
    failureMode: 'allow',
    bannedPatterns: ['[', '/launch/i'],
  });
  callAuxiliaryModel.mockRejectedValueOnce(new Error('Unavailable'));
  const outcome = await manager.applyOutputGuards(launchReply);
  expect(callAuxiliaryModel).toHaveBeenCalledTimes(1);
  expect(outcome.blocked).toBe(true);
  expect(outcome.resultText).toContain('banned patterns');
});

test('output guard blocks responses with banned phrases when mode=block', async () => {
  const homeDir = makeTempDir('hybridclaw-output-guard-home-');
  const cwd = makeTempDir('hybridclaw-output-guard-project-');
  installBundledPlugin(cwd);

  const config = loadRuntimeConfig();
  config.plugins.list = [
    {
      id: 'output-guard',
      enabled: true,
      config: {
        mode: 'block',
        bannedPhrases: ['stupid'],
        blockMessage: 'Response held by output guard.',
      },
    },
  ];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => config,
  });
  await manager.ensureInitialized();

  const outcome: PluginOutputGuardOutcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    resultText: "That's a stupid question, but here is the answer: 42.",
  });

  expect(outcome.blocked).toBe(true);
  expect(outcome.resultText).toBe(
    'Output guard violations: banned phrases: "stupid"',
  );
  expect(outcome.events).toHaveLength(1);
  expect(outcome.events[0]).toMatchObject({
    pluginId: 'output-guard',
    guardId: 'output-guard',
    action: 'block',
  });
});

test('output guard allows clean output unchanged', async () => {
  const homeDir = makeTempDir('hybridclaw-output-guard-home-');
  const cwd = makeTempDir('hybridclaw-output-guard-project-');
  installBundledPlugin(cwd);

  const config = loadRuntimeConfig();
  config.plugins.list = [
    {
      id: 'output-guard',
      enabled: true,
      config: {
        mode: 'block',
        bannedPhrases: ['guaranteed'],
      },
    },
  ];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => config,
  });
  await manager.ensureInitialized();

  const outcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    resultText:
      'Thanks for the question — the launch is on track for next Tuesday.',
  });

  expect(outcome.blocked).toBe(false);
  expect(outcome.resultText).toBe(
    'Thanks for the question — the launch is on track for next Tuesday.',
  );
  expect(outcome.events).toEqual([
    expect.objectContaining({ action: 'allow', guardId: 'output-guard' }),
  ]);
});

test('output guard applies a named profile selected by channel id', async () => {
  const homeDir = makeTempDir('hybridclaw-output-guard-home-');
  const cwd = makeTempDir('hybridclaw-output-guard-project-');
  installBundledPlugin(cwd);

  const config = loadRuntimeConfig();
  config.plugins.list = [
    {
      id: 'output-guard',
      enabled: true,
      config: {
        mode: 'block',
        bannedPhrases: ['default-only'],
        profiles: {
          support: {
            policy: 'Use the support voice.',
            bannedPhrases: ['dear customer'],
          },
        },
        channelProfiles: {
          'email:support@example.com': 'support',
        },
      },
    },
  ];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => config,
  });
  await manager.ensureInitialized();

  const channelSpecificOutcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    channelId: 'email:support@example.com',
    resultText: 'Dear customer, the launch remains on track.',
  });

  expect(channelSpecificOutcome.blocked).toBe(true);
  expect(channelSpecificOutcome.resultText).toBe(
    'Output guard violations: banned phrases: "dear customer"',
  );

  const defaultOutcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    channelId: 'web',
    resultText: 'Dear customer, the launch remains on track.',
  });

  expect(defaultOutcome.blocked).toBe(false);
  expect(defaultOutcome.resultText).toBe(
    'Dear customer, the launch remains on track.',
  );
});

test('output guard falls back to the default profile without a channel match', async () => {
  const homeDir = makeTempDir('hybridclaw-output-guard-home-');
  const cwd = makeTempDir('hybridclaw-output-guard-project-');
  installBundledPlugin(cwd);

  const config = loadRuntimeConfig();
  config.plugins.list = [
    {
      id: 'output-guard',
      enabled: true,
      config: {
        mode: 'block',
        bannedPhrases: ['default-only'],
        profiles: {
          sales: {
            bannedPhrases: ['sales-only'],
          },
        },
        channelProfiles: {
          'slack:C123': 'sales',
          'slack:C404': 'missing-profile',
        },
      },
    },
  ];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => config,
  });
  await manager.ensureInitialized();

  const unmappedOutcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    channelId: 'email:support@example.com',
    resultText: 'This default-only phrase should be blocked.',
  });

  expect(unmappedOutcome.blocked).toBe(true);
  expect(unmappedOutcome.resultText).toBe(
    'Output guard violations: banned phrases: "default-only"',
  );

  const missingProfileOutcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    channelId: 'slack:C404',
    resultText: 'This default-only phrase should also be blocked.',
  });

  expect(missingProfileOutcome.blocked).toBe(true);
  expect(missingProfileOutcome.resultText).toBe(
    'Output guard violations: banned phrases: "default-only"',
  );

  const statusCommand = manager.findCommand('output-guard');
  const status = await statusCommand?.handler([], {
    sessionId: 'session-output-guard-status',
    channelId: 'slack:C404',
    userId: 'user-1',
    username: 'alice',
    guildId: null,
  });
  expect(String(status)).toContain(
    'channel profile: missing-profile (missing -> default)',
  );
});

test('output guard rewrites non-compliant text via the configured rewriter', async () => {
  const homeDir = makeTempDir('hybridclaw-output-guard-home-');
  const cwd = makeTempDir('hybridclaw-output-guard-project-');
  installBundledPlugin(cwd);

  const auxiliary = await import('../src/providers/auxiliary.js');
  vi.mocked(auxiliary.callAuxiliaryModel).mockImplementation(
    async (request) => {
      const systemPrompt = String(request.messages[0]?.content || '');
      if (systemPrompt.includes('output guard rewriter')) {
        return {
          provider: 'hybridai',
          model: 'hybridai/default-chat',
          content:
            'We hold ourselves to a high bar and we will keep you posted.',
        };
      }
      return {
        provider: 'hybridai',
        model: 'hybridai/default-chat',
        content: JSON.stringify({
          verdict: 'compliant',
          reasons: [],
          severity: 'low',
        }),
      };
    },
  );

  const runtimeConfig = loadRuntimeConfig();
  runtimeConfig.plugins.list = [
    {
      id: 'output-guard',
      enabled: true,
      config: {
        mode: 'rewrite',
        bannedPhrases: ['stupid'],
        rewriter: {
          provider: 'default',
        },
      },
    },
  ];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => runtimeConfig,
  });
  await manager.ensureInitialized();

  const outcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    resultText: "That's a stupid question, but the launch is on Tuesday.",
  });

  expect(outcome.blocked).toBe(false);
  expect(outcome.resultText).toBe(
    'We hold ourselves to a high bar and we will keep you posted.',
  );
  expect(outcome.events).toHaveLength(1);
  expect(outcome.events[0]).toMatchObject({
    action: 'rewrite',
    pluginId: 'output-guard',
    guardId: 'output-guard',
  });
  expect(auxiliary.callAuxiliaryModel).toHaveBeenCalledTimes(2);
  expect(auxiliary.callAuxiliaryModel).toHaveBeenLastCalledWith(
    expect.objectContaining({
      provider: undefined,
      model: undefined,
    }),
  );
});

test('output guard rewrites when the classifier flags policy-only non-compliance', async () => {
  const homeDir = makeTempDir('hybridclaw-output-guard-home-');
  const cwd = makeTempDir('hybridclaw-output-guard-project-');
  installBundledPlugin(cwd);

  const auxiliary = await import('../src/providers/auxiliary.js');
  vi.mocked(auxiliary.callAuxiliaryModel).mockImplementation(
    async (request) => {
      const systemPrompt = String(request.messages[0]?.content || '');
      if (systemPrompt.includes('output guard rewriter')) {
        return {
          provider: 'hybridai',
          model: 'hybridai/default-chat',
          content:
            'Alles klar, Mein Herr. Selbstverstaendlich laeuft alles stabil.',
        };
      }
      expect(systemPrompt).toContain('mandatory output requirements');
      return {
        provider: 'hybridai',
        model: 'hybridai/default-chat',
        content: JSON.stringify({
          verdict: 'non_compliant',
          reasons: ['Does not use the requested German office style.'],
          severity: 'medium',
        }),
      };
    },
  );

  const config = loadRuntimeConfig();
  config.plugins.list = [
    {
      id: 'output-guard',
      enabled: true,
      config: {
        mode: 'rewrite',
        policy: 'Speak English like a German Verwaltungsbeamter',
        doList: ['Say "Alles klar", "Mein Herr", "Selbstverstaendlich"'],
      },
    },
  ];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => config,
  });
  await manager.ensureInitialized();

  const outcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    resultText: 'Hey Ben, running fine. What can I do for you?',
  });

  expect(outcome.blocked).toBe(false);
  expect(outcome.resultText).toBe(
    'Alles klar, Mein Herr. Selbstverstaendlich laeuft alles stabil.',
  );
  expect(outcome.events[0]).toMatchObject({
    action: 'rewrite',
    pluginId: 'output-guard',
    guardId: 'output-guard',
    reason:
      'Output guard reviewer flagged: Does not use the requested German office style.',
  });
  expect(auxiliary.callAuxiliaryModel).toHaveBeenCalledTimes(2);
});

test('output guard defaults rewrite mode to the default model', async () => {
  const homeDir = makeTempDir('hybridclaw-output-guard-home-');
  const cwd = makeTempDir('hybridclaw-output-guard-project-');
  installBundledPlugin(cwd);

  const auxiliary = await import('../src/providers/auxiliary.js');
  vi.mocked(auxiliary.callAuxiliaryModel).mockImplementation(
    async (request) => {
      const systemPrompt = String(request.messages[0]?.content || '');
      if (systemPrompt.includes('output guard rewriter')) {
        return {
          provider: 'hybridai',
          model: 'hybridai/default-chat',
          content: 'That question is not aligned with the launch plan.',
        };
      }
      return {
        provider: 'hybridai',
        model: 'hybridai/default-chat',
        content: JSON.stringify({
          verdict: 'compliant',
          reasons: [],
          severity: 'low',
        }),
      };
    },
  );

  const config = loadRuntimeConfig();
  config.plugins.list = [
    {
      id: 'output-guard',
      enabled: true,
      config: {
        mode: 'rewrite',
        bannedPhrases: ['stupid'],
      },
    },
  ];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => config,
  });
  await manager.ensureInitialized();

  const outcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    model: 'vllm/Qwen/Qwen3.6-27B-FP8',
    resultText: 'That is a stupid question.',
  });

  expect(outcome.blocked).toBe(false);
  expect(outcome.resultText).toBe(
    'That question is not aligned with the launch plan.',
  );
  expect(outcome.events[0]).toMatchObject({ action: 'rewrite' });
  expect(auxiliary.callAuxiliaryModel).toHaveBeenLastCalledWith(
    expect.objectContaining({
      provider: 'vllm',
      model: 'vllm/Qwen/Qwen3.6-27B-FP8',
      timeoutMs: 300_000,
    }),
  );
});

test('output guard warns and leaves output unchanged when mode=flag', async () => {
  const homeDir = makeTempDir('hybridclaw-output-guard-home-');
  const cwd = makeTempDir('hybridclaw-output-guard-project-');
  installBundledPlugin(cwd);

  const config = loadRuntimeConfig();
  config.plugins.list = [
    {
      id: 'output-guard',
      enabled: true,
      config: {
        mode: 'flag',
        bannedPhrases: ['stupid'],
      },
    },
  ];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => config,
  });
  await manager.ensureInitialized();

  const outcome = await manager.applyOutputGuards({
    ...baseGuardContext,
    resultText: 'That is a stupid question.',
  });

  expect(outcome.blocked).toBe(false);
  expect(outcome.resultText).toBe('That is a stupid question.');
  expect(outcome.events).toEqual([
    expect.objectContaining({
      action: 'warn',
      pluginId: 'output-guard',
      guardId: 'output-guard',
      reason: 'Output guard violations: banned phrases: "stupid"',
    }),
  ]);
});
