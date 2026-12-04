import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { cleanupGatewayRuntime } from './helpers/gateway-test-setup.js';
import { writeZipArchive } from './helpers/zip-archive.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTemp = useTempDir();
useCleanMocks({
  cleanup: cleanupGatewayRuntime,
  resetModules: true,
  unstubAllEnvs: true,
  unstubAllGlobals: true,
});
const listing = 'https://clawhub.ai/example/skills/weather';
let root: string;

beforeEach(() => {
  root = makeTemp();
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', root);
  vi.stubEnv('CLAWHUB_API_BASE_URL', 'https://registry.example.com/api/v1');
  vi.stubEnv('HYBRIDCLAW_DISABLE_CONFIG_WATCHER', '1');
});

test.each([listing, 'clawhub/@example/weather', '@example/weather'])(
  'installs the selected release and finds that copy in the catalog: %s',
  async (source) => {
    const { installSkillPackage } = await import(
      '../src/skills/skills-lifecycle.js'
    );
    const { importedSkillCatalogLine } = await import(
      '../src/skills/skill-import-output.js'
    );
    const archive = path.join(root, 'weather.zip');
    await writeZipArchive(archive, [
      {
        name: 'SKILL.md',
        content:
          '---\nname: weather\ndescription: Check the forecast.\n---\nWeather\n',
      },
    ]);
    const fetcher = vi.fn(async (address: string) => {
      const url = new URL(address);
      if (!url.searchParams.has('ownerHandle'))
        return Response.json(
          { code: 'AMBIGUOUS_SKILL_SLUG', matches: ['example', 'another'] },
          { status: 409 },
        );
      expect(url.searchParams.get('ownerHandle')).toBe('example');
      if (url.pathname === '/api/v1/skills/weather')
        return Response.json({
          skill: { slug: 'weather' },
          owner: { handle: 'example' },
          latestVersion: { version: '1.0.0' },
        });
      expect(url.pathname).toBe('/api/v1/download');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        ownerHandle: 'example',
        slug: 'weather',
        version: '1.0.0',
      });
      return new Response(fs.readFileSync(archive));
    });
    vi.stubGlobal('fetch', fetcher);
    const installed = await installSkillPackage(source);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(installed).toMatchObject({
      resolvedSource: listing,
      guardVerdict: 'safe',
      manifest: { name: 'weather', version: '1.0.0' },
    });
    expect(importedSkillCatalogLine(installed)).toBe(
      'Catalog: weather [enabled]',
    );
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(installed.skillDir, '.import-source.json'),
          'utf8',
        ),
      ).source,
    ).toBe(listing);
  },
);

test.each([
  ['clawhub/weather', 409, {}, /409/],
  [
    listing,
    200,
    { owner: { handle: 'another' }, skill: { slug: 'weather' } },
    /publisher/,
  ],
  [
    listing,
    200,
    { owner: { handle: 'example' }, skill: { slug: 'another' } },
    /publisher/,
  ],
  [listing, 200, { skill: { slug: 'weather' } }, /publisher/],
] as const)(
  'rejects ambiguous or mismatched identities before downloading %s %s %j',
  async (source, status, detail, error) => {
    const { importSkill } = await import('../src/skills/skills-import.js');
    const fetcher = vi.fn(async () => Response.json(detail, { status }));
    await expect(importSkill(source, { fetchImpl: fetcher })).rejects.toThrow(
      error,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(root, 'skills', 'weather'))).toBe(false);
  },
);

test('preserves declared package versions including invalid versions for validation', async () => {
  const { applyRegistrySkillVersion, parseSkillManifestFile } = await import(
    '../src/skills/skill-manifest.js'
  );
  const file = path.join(root, 'SKILL.md');
  for (const version of ['2.0.0', 'invalid']) {
    const raw = `---\nname: weather\nmanifest:\n  version: ${version}\n---\n`;
    fs.writeFileSync(file, raw);
    applyRegistrySkillVersion(file, '1.0.0');
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
    if (version === 'invalid')
      expect(() =>
        parseSkillManifestFile(
          file,
          { name: 'weather' },
          { requireVersion: true },
        ),
      ).toThrow(/invalid version/);
  }
});
