#!/usr/bin/env node

// Writes dist/plugin-sdk.d.ts, the only declarations the package ships, as one
// self-contained file. tsc emits per-module declarations for src/ and for each
// workspace package into a cache dir, and rolldown-plugin-dts inlines everything
// the SDK reaches: the workspace packages are private, so a plugin's type check
// could not resolve an import of them.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { rolldown } from 'rolldown';
import { dts } from 'rolldown-plugin-dts';

// Not under node_modules, whose files rolldown-plugin-dts leaves external.
const declarationsDir = 'dist/.declarations';
const WORKSPACE_PACKAGES = ['contracts', 'shared'];
const packageDeclarationsDir = (name) =>
  path.resolve(declarationsDir, '.packages', name);

const removeDeclarations = () =>
  fs.rmSync(declarationsDir, { recursive: true, force: true });
removeDeclarations();
// Also after a failure: release-check rejects directories under dist/.
process.on('exit', removeDeclarations);
const tsc = path.join(
  path.dirname(
    createRequire(import.meta.url).resolve('typescript/package.json'),
  ),
  'bin/tsc',
);
for (const args of [
  ['--outDir', declarationsDir],
  ...WORKSPACE_PACKAGES.map((name) => [
    '-p',
    `packages/${name}`,
    '--noEmit',
    'false',
    '--declaration',
    '--emitDeclarationOnly',
    '--rootDir',
    `packages/${name}/src`,
    '--outDir',
    packageDeclarationsDir(name),
  ]),
]) {
  const emitted = spawnSync(process.execPath, [tsc, ...args], {
    stdio: 'inherit',
  });
  if (emitted.status !== 0) process.exit(emitted.status ?? 1);
}

// Resolve the packages' imports to the declarations emitted above, ahead of
// rolldown-plugin-dts, which would otherwise compile their .ts sources again.
const workspaceDeclarations = {
  name: 'workspace-declarations',
  resolveId: {
    order: 'pre',
    handler(source) {
      if (!source.startsWith('@hybridclaw/')) return null;
      const match = /^@hybridclaw\/([^/]+)\/(.+)$/.exec(source);
      // rolldown-plugin-dts would leave an unknown one as an external import.
      if (!match || !WORKSPACE_PACKAGES.includes(match[1]))
        throw new Error(`Cannot inline private workspace import ${source}`);
      return path.join(packageDeclarationsDir(match[1]), `${match[2]}.d.ts`);
    },
  },
};

const bundle = await rolldown({
  input: path.resolve(declarationsDir, 'plugin-sdk.d.ts'),
  // npm packages and node: builtins stay imports, as in the JS bundle.
  external: (id) =>
    !id.startsWith('.') &&
    !path.isAbsolute(id) &&
    !id.startsWith('@hybridclaw/'),
  // Every input is already a declaration, so no generator runs; 'oxc' only
  // keeps the plugin from starting its own TypeScript program.
  plugins: [
    workspaceDeclarations,
    dts({ dtsOnly: true, generator: 'oxc', tsconfig: false }),
  ],
  // onwarn fails the build, and a slow machine is not a defect in the output.
  checks: { bundlerTimings: false },
  onwarn(warning) {
    throw new Error(warning.message);
  },
});
await bundle.write({
  dir: 'dist',
  entryFileNames: 'plugin-sdk.d.ts',
  format: 'es',
});
await bundle.close();
