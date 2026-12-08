/**
 * Flags a `~/.hybridclaw/plugins/<id>` copy of a bundled plugin that
 * HybridClaw now enables in place. Such copies predate in-place installs and
 * never upgrade, so they miss the bundled plugin's fixes and the skills it
 * ships. NOT a general plugin health check: plugins with installable
 * dependencies still live in a home copy by design and are not flagged, and a
 * disabled plugin is left alone because reinstalling would enable it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getRuntimeConfig } from '../../config/runtime-config.js';
import { DEFAULT_RUNTIME_HOME_DIR } from '../../config/runtime-paths.js';
import { resolveInstallPath } from '../../infra/install-root.js';
import {
  hasInstallablePluginDependencies,
  planPluginDependencyInstall,
} from '../../plugins/plugin-dependencies.js';
import {
  loadPluginManifest,
  MANIFEST_FILE_NAME,
} from '../../plugins/plugin-discovery.js';
import type { DiagResult } from '../types.js';
import { makeResult, shortenHomePath } from '../utils.js';

const LABEL = 'Bundled plugins';

type StaleCopy = { id: string; bundledDir: string };

function findStaleCopy(homeCopy: string, disabled: Set<string>) {
  const homeManifest = path.join(homeCopy, MANIFEST_FILE_NAME);
  if (!fs.existsSync(homeManifest)) return null;
  const id = path.basename(homeCopy);
  if (disabled.has(id)) return null;
  // Install names the dir after the manifest id; anything else is a
  // hand-placed plugin the fix must not delete.
  if (loadPluginManifest(homeManifest).id !== id) return null;
  const bundledDir = resolveInstallPath('plugins', id);
  const bundledManifest = path.join(bundledDir, MANIFEST_FILE_NAME);
  if (!fs.existsSync(bundledManifest)) return null;
  const manifest = loadPluginManifest(bundledManifest);
  if (manifest.id !== id) return null;
  const plan = planPluginDependencyInstall(bundledDir, manifest);
  if (hasInstallablePluginDependencies(plan)) return null;
  return { id, bundledDir };
}

function listStaleHomeCopies(homeDir: string): StaleCopy[] {
  const pluginsDir = path.join(homeDir, 'plugins');
  if (!fs.existsSync(pluginsDir)) return [];
  const disabled = new Set(
    getRuntimeConfig()
      .plugins.list.filter((entry) => entry.enabled === false)
      .map((entry) => entry.id),
  );
  return fs
    .readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => findStaleCopy(path.join(pluginsDir, entry.name), disabled))
    .filter((copy): copy is StaleCopy => copy !== null);
}

export async function checkBundledPluginCopies(
  homeDir: string = DEFAULT_RUNTIME_HOME_DIR,
): Promise<DiagResult[]> {
  const stale = listStaleHomeCopies(homeDir);
  if (stale.length === 0) {
    return [
      makeResult('config', LABEL, 'ok', 'No stale bundled plugin copies'),
    ];
  }
  const pluginsDir = shortenHomePath(path.join(homeDir, 'plugins'));
  const ids = stale.map((copy) => copy.id).join(', ');
  return [
    makeResult(
      'config',
      LABEL,
      'warn',
      `Copies in ${pluginsDir} shadow the bundled ${ids} and miss their updates and skills; run \`hybridclaw plugin reinstall <id>\``,
      {
        summary: `Replace the ${pluginsDir} copies of ${ids} with the bundled plugins (local changes to those copies are deleted)`,
        requiresApproval: true,
        apply: async () => {
          // Loaded only for the fix: install pulls in the plugin manager.
          const { reinstallPlugin } = await import(
            '../../plugins/plugin-install.js'
          );
          for (const copy of stale) {
            await reinstallPlugin(copy.bundledDir, { homeDir });
          }
        },
      },
    ),
  ];
}
