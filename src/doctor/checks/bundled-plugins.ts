/**
 * Flags a `~/.hybridclaw/plugins/<id>` copy of a bundled plugin that
 * HybridClaw now enables in place. Such copies predate in-place installs and
 * never upgrade, so they miss the bundled plugin's fixes and the skills it
 * ships. NOT a general plugin health check: plugins with installable
 * dependencies still live in a home copy by design and are not flagged.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_RUNTIME_HOME_DIR } from '../../config/runtime-paths.js';
import {
  hasInstallablePluginDependencies,
  planPluginDependencyInstall,
} from '../../plugins/plugin-dependencies.js';
import {
  loadPluginManifest,
  MANIFEST_FILE_NAME,
} from '../../plugins/plugin-discovery.js';
import {
  listBundledInstallablePlugins,
  reinstallPlugin,
} from '../../plugins/plugin-install.js';
import type { DiagResult } from '../types.js';
import { makeResult, shortenHomePath } from '../utils.js';

const LABEL = 'Bundled plugins';

function listStaleHomeCopies(homeDir: string): string[] {
  const stale: string[] = [];
  for (const plugin of listBundledInstallablePlugins()) {
    const homeCopy = path.join(homeDir, 'plugins', plugin.id);
    if (!fs.existsSync(path.join(homeCopy, MANIFEST_FILE_NAME))) continue;
    const manifest = loadPluginManifest(
      path.join(plugin.dir, MANIFEST_FILE_NAME),
    );
    const plan = planPluginDependencyInstall(plugin.dir, manifest);
    if (hasInstallablePluginDependencies(plan)) continue;
    stale.push(plugin.id);
  }
  return stale;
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
  return [
    makeResult(
      'config',
      LABEL,
      'warn',
      `Old copies in ${pluginsDir} shadow the bundled ${stale.join(', ')} and miss their updates and skills; run \`hybridclaw plugin reinstall <id>\``,
      {
        summary: `Reinstall ${stale.join(', ')} from the bundled copy`,
        requiresApproval: true,
        apply: async () => {
          for (const id of stale) await reinstallPlugin(id, { homeDir });
        },
      },
    ),
  ];
}
