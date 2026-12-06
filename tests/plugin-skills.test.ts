/**
 * Plugin-shipped skills: `<plugin>/skills/` joins the skill catalog only while
 * the plugin is selected by discovery, so a plugin installs and removes its
 * own skills together with its tools.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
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

function writeSkill(dir: string, name: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Test skill ${name}\n---\n\nBody.\n`,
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

async function setup(pluginList: Array<{ id: string; enabled: boolean }>) {
  const root = makeTempDir();
  const pluginDir = writeHomePlugin(root, 'demo-plugin');
  writeSkill(path.join(pluginDir, 'skills', 'demo-skill'), 'demo-skill');
  writeSkill(path.join(pluginDir, 'skills', 'pdf'), 'pdf');
  writeSkill(path.join(root, 'bundled-skills', 'pdf'), 'pdf');
  const runtime = await loadIsolatedSkillsRuntime(root);
  const config = await import('../src/config/runtime-config.ts');
  config.ensureRuntimeConfigFile();
  config.updateRuntimeConfig((draft) => {
    draft.plugins.list = pluginList.map((entry) => ({ ...entry, config: {} }));
  });
  const sources = () =>
    new Map(
      runtime.skills
        .loadSkillCatalog()
        .map((skill) => [skill.name, skill.source] as const),
    );
  return { pluginDir, runtime, sources };
}

describe('plugin skills', () => {
  test('an enabled home plugin contributes its skills with source plugin', async () => {
    const { pluginDir, sources, runtime } = await setup([]);
    const catalog = runtime.skills.loadSkillCatalog();
    const demo = catalog.find((skill) => skill.name === 'demo-skill');

    expect(demo?.source).toBe('plugin');
    expect(demo?.filePath).toBe(
      path.join(pluginDir, 'skills', 'demo-skill', 'SKILL.md'),
    );
    // Plugin skills sit above bundled ones in precedence.
    expect(sources().get('pdf')).toBe('plugin');
  });

  test('a disabled plugin contributes no skills', async () => {
    const { sources } = await setup([{ id: 'demo-plugin', enabled: false }]);

    expect(sources().has('demo-skill')).toBe(false);
    expect(sources().get('pdf')).toBe('bundled');
  });

  test.each([
    { enabled: true, expected: true },
    { enabled: false, expected: false },
  ])('bundled media-tools skills follow the plugin (enabled: $enabled)', async ({
    enabled,
    expected,
  }) => {
    const { sources } = await setup(
      enabled ? [{ id: 'media-tools', enabled: true }] : [],
    );
    const catalog = sources();

    for (const name of MEDIA_TOOLS_SKILLS) {
      expect(catalog.has(name)).toBe(expected);
      if (expected) expect(catalog.get(name)).toBe('plugin');
    }
  });
});
