#!/usr/bin/env node

import { spawnSync } from 'node:child_process';

const requiredExactPaths = [
  'package.json',
  'npm-shrinkwrap.json',
  'README.md',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'dist/cli.js',
  'plugin-sdk.js',
  'plugin-sdk.d.ts',
  'dist/plugin-sdk.js',
  'dist/plugin-sdk.d.ts',
  'console/dist/index.html',
  'scripts/postinstall-container.mjs',
  // Without this manifest the container bootstrap silently no-ops
  // ('missing-container-package'), shipping an empty container runtime.
  'container/package.json',
  'container/dist/index.js',
  'container/npm-shrinkwrap.json',
  // media-tools ships the image, video, and speech skills with its tools.
  'plugins/media-tools/hybridclaw.plugin.yaml',
  'plugins/media-tools/src/index.js',
  'plugins/media-tools/skills/image-generation/SKILL.md',
  'plugins/media-tools/skills/video-generation/SKILL.md',
  'plugins/media-tools/skills/speech.transcribe/SKILL.md',
  'plugins/media-tools/skills/speech.detect-language/SKILL.md',
  'plugins/connector-events/hybridclaw.plugin.yaml',
  'plugins/connector-events/package.json',
  'plugins/connector-events/src/index.js',
  // Human distillation ships as an install-on-demand plugin.
  'plugins/distill/hybridclaw.plugin.yaml',
  'plugins/distill/package.json',
  'plugins/distill/src/index.js',
  'plugins/public-warnings/hybridclaw.plugin.yaml',
  'plugins/public-warnings/package.json',
  'plugins/public-warnings/src/index.js',
  'plugins/public-warnings/src/nina.js',
  'plugins/tier-router/hybridclaw.plugin.yaml',
  'plugins/tier-router/src/index.js',
  'plugins/tier-router/src/routing.js',
  // The install-on-demand LINE channel plugin ships as source; enabling it
  // installs its isolated dependency closure from this bundled directory.
  'plugins/line/hybridclaw.plugin.yaml',
  'plugins/line/package.json',
  'plugins/line/package-lock.json',
  'plugins/line/src/index.js',
  'plugins/line/src/transport.js',
  'plugins/line/src/connection.js',
  'plugins/line/src/delivery.js',
  'plugins/line/src/inbound.js',
  // Vendor browser providers are bundled install-on-demand plugins.
  'plugins/browser-use-cloud/hybridclaw.plugin.yaml',
  'plugins/browser-use-cloud/src/index.js',
  'plugins/camofox/hybridclaw.plugin.yaml',
  'plugins/camofox/package-lock.json',
  'plugins/camofox/src/index.js',
  'plugins/mac-cua/hybridclaw.plugin.yaml',
  'plugins/mac-cua/src/index.js',
  'plugins/managed-cloud/hybridclaw.plugin.yaml',
  'plugins/managed-cloud/src/index.js',
  // Twilio voice ships as an explicitly enabled plugin.
  'plugins/twilio-voice/hybridclaw.plugin.yaml',
  'plugins/twilio-voice/package.json',
  'plugins/twilio-voice/src/index.js',
  'plugins/twilio-voice/src/runtime.js',
  'plugins/vonage-voice/hybridclaw.plugin.yaml',
  'plugins/vonage-voice/package.json',
  'plugins/vonage-voice/src/index.js',
  'plugins/vonage-voice/src/runtime.js',
];

const requiredPrefixes = [
  'dist/',
  'skills/',
  'templates/',
  'docs/',
  'console/dist/',
  'packages/shared/',
];

const forbiddenPathPatterns = [
  /^src\//,
  /^tests\//,
  /^\.github\//,
  /^scripts\//,
  /^vitest\..*\.ts$/,
  /^biome\.json$/,
  /^tsconfig\.json$/,
  // The bundles write only to the top of dist/, as does the one plugin SDK
  // declaration file; nothing is nested.
  /^dist\/.+\//,
  // Packaged installs pull the agent image; the host sandbox runs container/dist.
  /^container\/src\//,
  /\.test\.(ts|tsx|js|mjs|cjs|d\.ts)(\.map)?$/,
];

function fail(message) {
  console.error(`release-check: ${message}`);
  process.exit(1);
}

function runPackDryJson() {
  const command = spawnSync(
    'npm',
    ['pack', '--silent', '--dry-run', '--json', '--ignore-scripts'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NPM_CONFIG_CACHE:
          process.env.NPM_CONFIG_CACHE || '/tmp/hybridclaw-npm-cache',
      },
    },
  );

  if (command.status !== 0) {
    const details = command.stderr?.trim() || command.stdout?.trim();
    fail(`npm pack --dry-run failed${details ? `\n${details}` : ''}`);
  }

  const raw = `${command.stdout || ''}${command.stderr || ''}`;
  const jsonStart = raw.indexOf('[');
  const jsonEnd = raw.lastIndexOf(']');
  if (jsonStart < 0) {
    fail('could not find JSON output from npm pack --dry-run.');
  }
  if (jsonEnd < jsonStart) {
    fail('could not determine JSON bounds from npm pack --dry-run output.');
  }

  let parsed;
  try {
    parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    fail(`failed to parse npm pack JSON: ${msg}`);
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    fail('npm pack --dry-run returned an empty result.');
  }
  return parsed[0];
}

function main() {
  const result = runPackDryJson();
  const files = Array.isArray(result.files) ? result.files : [];
  const paths = files
    .map((entry) => (entry && typeof entry.path === 'string' ? entry.path : ''))
    .filter(Boolean);
  const pathSet = new Set(paths);

  const missingExact = requiredExactPaths.filter((path) => !pathSet.has(path));
  const missingPrefixes = requiredPrefixes.filter(
    (prefix) => !paths.some((path) => path.startsWith(prefix)),
  );
  const forbidden = paths
    .filter(
      (path) =>
        path !== 'scripts/postinstall-container.mjs' &&
        forbiddenPathPatterns.some((pattern) => pattern.test(path)),
    )
    .sort();

  if (
    missingExact.length > 0 ||
    missingPrefixes.length > 0 ||
    forbidden.length > 0
  ) {
    if (missingExact.length > 0) {
      console.error('release-check: missing required files:');
      for (const path of missingExact) console.error(`  - ${path}`);
    }

    if (missingPrefixes.length > 0) {
      console.error('release-check: missing required file groups:');
      for (const prefix of missingPrefixes) console.error(`  - ${prefix}*`);
    }

    if (forbidden.length > 0) {
      console.error('release-check: forbidden files found in npm pack:');
      for (const path of forbidden) console.error(`  - ${path}`);
    }

    process.exit(1);
  }

  console.log(
    `release-check: npm pack contents look OK (${result.entryCount ?? paths.length} files).`,
  );
}

main();
