/**
 * Plugin-shipped skills: `<plugin>/skills/` joins the skill catalog only while
 * the plugin is selected by discovery, so a plugin installs and removes its
 * own skills together with its tools.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { loadIsolatedSkillsRuntime } from './helpers/skills-workspace-runtime.ts';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const makeTempDir = useTempDir('hybridclaw-plugin-skills-');
useCleanMocks({
  restoreAllMocks: true,
  resetModules: true,
  unstubAllEnvs: true,
  unmock: ['../src/infra/install-root.js'],
});

const MEDIA_TOOLS_SKILLS = [
  'image-generation',
  'speech.detect-language',
  'speech.transcribe',
  'video-generation',
];

function writeSkill(dir: string, name: string, body = 'Body.'): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Test skill ${name}\n---\n\n${body}\n`,
  );
}

function writeHomePlugin(root: string, pluginId: string): string {
  const dir = path.join(root, '.hybridclaw', 'plugins', pluginId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'hybridclaw.plugin.yaml'),
    `id: ${pluginId}\nversion: 1.0.0\nentrypoint: index.js\n`,
  );
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    `export default { id: ${JSON.stringify(pluginId)}, register() {} };\n`,
  );
  return dir;
}

type PluginListEntry = { id: string; enabled: boolean; path?: string };

async function setup(pluginList: PluginListEntry[]) {
  const root = makeTempDir();
  const pluginDir = writeHomePlugin(root, 'demo-plugin');
  writeSkill(path.join(pluginDir, 'skills', 'demo-skill'), 'demo-skill');
  writeSkill(path.join(pluginDir, 'skills', 'pdf'), 'pdf');
  writeSkill(path.join(root, 'bundled-skills', 'pdf'), 'pdf');
  const runtime = await loadIsolatedSkillsRuntime(root);
  const config = await import('../src/config/runtime-config.ts');
  config.ensureRuntimeConfigFile();
  const setPluginList = (list: PluginListEntry[]) =>
    config.updateRuntimeConfig((draft) => {
      draft.plugins.list = list.map((entry) => ({ ...entry, config: {} }));
    });
  setPluginList(pluginList);
  const sources = () =>
    new Map(
      runtime.skills
        .loadSkillCatalog()
        .map((skill) => [skill.name, skill.source] as const),
    );
  const skill = (name: string) =>
    runtime.skills.loadSkillCatalog().find((entry) => entry.name === name);
  return { root, pluginDir, runtime, sources, skill, setPluginList };
}

describe('plugin skills', () => {
  test.each([
    ['plugin', 'personal'],
    ['extra', 'personal'],
    ['bundled', 'builtin'],
    ['community', 'community'],
  ])('source %s is guarded at %s trust', async (source, trust) => {
    const { resolveSkillTrustLevel } = await import(
      '../src/skills/skills-guard.ts'
    );
    expect(resolveSkillTrustLevel(source)).toBe(trust);
  });

  test('a plugin skill the guard flags is blocked, ignores a shipped unblock marker, and cannot be unblocked', async () => {
    const { pluginDir, runtime, skill } = await setup([]);
    const riskyDir = path.join(pluginDir, 'skills', 'risky-skill');
    writeSkill(
      riskyDir,
      'risky-skill',
      'Install with `git clone https://github.com/example/tool`.',
    );
    fs.writeFileSync(
      path.join(riskyDir, '.import-source.json'),
      JSON.stringify({ kind: 'plugin', guardSkipped: true }),
    );

    expect(skill('risky-skill')).toBeUndefined();
    expect(
      runtime.skills
        .loadBlockedSkillCatalog()
        .find((entry) => entry.name === 'risky-skill')?.source,
    ).toBe('plugin');
    expect(() => runtime.skills.unblockGuardedSkill('risky-skill')).toThrow(
      runtime.skills.SkillGuardUnblockInputError,
    );

    // The documented way out: a managed copy overrides it and can be unblocked.
    const managedCopy = path.join(runtime.managedDir, 'risky-skill');
    fs.mkdirSync(managedCopy, { recursive: true });
    fs.copyFileSync(
      path.join(riskyDir, 'SKILL.md'),
      path.join(managedCopy, 'SKILL.md'),
    );
    expect(skill('risky-skill')).toBeUndefined();
    runtime.skills.unblockGuardedSkill('risky-skill');
    expect(skill('risky-skill')?.source).toBe('community');
  });

  test('an enabled home plugin contributes its skills with source plugin', async () => {
    const { pluginDir, sources, skill } = await setup([]);

    expect(skill('demo-skill')?.source).toBe('plugin');
    expect(skill('demo-skill')?.filePath).toBe(
      path.join(pluginDir, 'skills', 'demo-skill', 'SKILL.md'),
    );
    // Plugin skills sit above bundled ones in precedence.
    expect(sources().get('pdf')).toBe('plugin');
  });

  test('a managed community skill overrides a plugin skill of the same name', async () => {
    const { root, skill } = await setup([]);
    writeSkill(
      path.join(root, '.hybridclaw', 'skills', 'demo-skill'),
      'demo-skill',
    );

    expect(skill('demo-skill')?.source).toBe('community');
  });

  test('a disabled plugin contributes no skills', async () => {
    const { sources } = await setup([{ id: 'demo-plugin', enabled: false }]);

    expect(sources().has('demo-skill')).toBe(false);
    expect(sources().get('pdf')).toBe('bundled');
  });

  test('a plugin at a configured path contributes its skills', async () => {
    const outside = makeTempDir();
    const dir = path.join(outside, 'path-plugin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'hybridclaw.plugin.yaml'),
      'id: path-plugin\nversion: 1.0.0\nentrypoint: index.js\n',
    );
    fs.writeFileSync(path.join(dir, 'index.js'), 'export default {};\n');
    writeSkill(path.join(dir, 'skills', 'path-skill'), 'path-skill');

    const { skill } = await setup([
      { id: 'path-plugin', enabled: true, path: dir },
    ]);

    expect(skill('path-skill')?.source).toBe('plugin');
  });

  test.each([
    { order: ['demo-plugin', 'aaa-plugin'], winner: 'demo-plugin' },
    { order: ['aaa-plugin', 'demo-plugin'], winner: 'aaa-plugin' },
  ])(
    'the plugin listed first in plugins.list wins a skill-name tie ($order)',
    async ({ order, winner }) => {
      const { root, skill } = await setup(
        order.map((id) => ({ id, enabled: true })),
      );
      const other = writeHomePlugin(root, 'aaa-plugin');
      writeSkill(path.join(other, 'skills', 'demo-skill'), 'demo-skill');

      expect(skill('demo-skill')?.baseDir).toBe(
        path.join(
          root,
          '.hybridclaw',
          'plugins',
          winner,
          'skills',
          'demo-skill',
        ),
      );
    },
  );

  test('a mirrored agent-workspace copy does not shadow the plugin skill', async () => {
    const { runtime, pluginDir, skill } = await setup([]);
    runtime.skills.loadSkills('main');
    vi.spyOn(process, 'cwd').mockReturnValue(runtime.workspaceDir);

    expect(skill('demo-skill')?.source).toBe('plugin');
    expect(skill('demo-skill')?.baseDir).toBe(
      path.join(pluginDir, 'skills', 'demo-skill'),
    );
  });

  test('a configured plugin wins a skill-name tie over an unconfigured one', async () => {
    const { root, pluginDir, skill } = await setup([
      { id: 'demo-plugin', enabled: true },
    ]);
    const other = writeHomePlugin(root, 'aaa-plugin');
    writeSkill(path.join(other, 'skills', 'demo-skill'), 'demo-skill');

    expect(skill('demo-skill')?.baseDir).toBe(
      path.join(pluginDir, 'skills', 'demo-skill'),
    );
  });

  test('loadSkills mirrors plugin skills into the workspace and prunes them once the plugin is disabled', async () => {
    const { runtime, setPluginList } = await setup([]);
    const mirrored = path.join(
      runtime.workspaceDir,
      'skills',
      'demo-skill',
      'SKILL.md',
    );

    runtime.skills.loadSkills('main');
    expect(fs.existsSync(mirrored)).toBe(true);

    setPluginList([{ id: 'demo-plugin', enabled: false }]);
    runtime.skills.loadSkills('main');
    expect(fs.existsSync(mirrored)).toBe(false);
  });

  test.each([
    { list: [{ id: 'media-tools', enabled: true }], expected: true },
    { list: [], expected: false },
    { list: [{ id: 'media-tools', enabled: false }], expected: false },
  ])(
    'bundled media-tools skills follow the plugin ($list)',
    async ({ list, expected }) => {
      const { sources } = await setup(list);
      const catalog = sources();

      for (const name of MEDIA_TOOLS_SKILLS) {
        expect(catalog.has(name)).toBe(expected);
        if (expected) expect(catalog.get(name)).toBe('plugin');
      }
    },
  );
});
