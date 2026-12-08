/**
 * Plugin discovery — which plugin directories are selected for this config.
 *
 * Synchronous and free of plugin code: it reads manifests and the
 * `plugins.list` config, never imports an entrypoint. The skill loader uses
 * it to find enabled plugins' `skills/` without starting the plugin manager.
 *
 * NOT loading (`plugin-manager.ts` imports, registers, and may still fail a
 * selected plugin) and NOT install (`plugin-install.ts` copies and enables).
 */

import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  getRuntimeConfig,
  type RuntimeConfig,
} from '../config/runtime-config.js';
import { DEFAULT_RUNTIME_HOME_DIR } from '../config/runtime-paths.js';
import { resolveInstallPath } from '../infra/install-root.js';
import { logger } from '../logger.js';
import { normalizeOptionalTrimmedString } from '../utils/normalized-strings.js';
import { isRecord } from '../utils/type-guards.js';
import {
  normalizeManifestCliCommands,
  normalizeManifestCommands,
} from './plugin-cli-commands.js';
import type {
  PluginBinaryRequirement,
  PluginCandidate,
  PluginConfigSchema,
  PluginConfigUiHint,
  PluginExternalDependency,
  PluginInstallSpec,
  PluginManifest,
  PluginPackageDependency,
} from './plugin-types.js';

export const MANIFEST_FILE_NAME = 'hybridclaw.plugin.yaml';
const DEFAULT_ENTRYPOINT_CANDIDATES = [
  'index.js',
  'index.mjs',
  'index.cjs',
  path.join('dist', 'index.js'),
  'index.ts',
];

type RuntimePluginConfigEntryLike = {
  id: string;
  enabled: boolean;
  path?: string;
  config: Record<string, unknown>;
};

function comparePluginCandidates(
  left: PluginCandidate,
  right: PluginCandidate,
  configuredOrder: ReadonlyMap<string, number>,
): number {
  const leftOrder = configuredOrder.get(left.id);
  const rightOrder = configuredOrder.get(right.id);
  const leftConfigured = leftOrder !== undefined;
  const rightConfigured = rightOrder !== undefined;
  if (leftConfigured !== rightConfigured) {
    return leftConfigured ? -1 : 1;
  }
  if (leftOrder !== undefined && rightOrder !== undefined) {
    return leftOrder - rightOrder;
  }
  return left.id.localeCompare(right.id);
}

export function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const normalized = entry.trim();
    if (!normalized) continue;
    out.push(normalized);
  }
  return out;
}

function normalizePluginKind(value: unknown): PluginManifest['kind'] {
  return value === 'memory' ||
    value === 'provider' ||
    value === 'channel' ||
    value === 'tool' ||
    value === 'prompt-hook' ||
    value === 'output-guard' ||
    value === 'middleware'
    ? value
    : undefined;
}

function normalizePluginInstallKind(value: unknown): PluginInstallSpec['kind'] {
  return value === 'npm' || value === 'node' || value === 'download'
    ? value
    : 'npm';
}

function normalizePluginInstallSpecs(
  value: unknown,
): PluginInstallSpec[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(isRecord).map((entry) => ({
    kind: normalizePluginInstallKind(entry.kind),
    package: normalizeOptionalTrimmedString(entry.package),
    url: normalizeOptionalTrimmedString(entry.url),
  }));
}

function normalizePluginPackageDependencies(
  value: unknown,
): PluginPackageDependency[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PluginPackageDependency[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') {
      const pkg = normalizeOptionalTrimmedString(entry);
      if (!pkg) continue;
      out.push({ package: pkg });
      continue;
    }
    if (!isRecord(entry)) continue;
    const pkg = normalizeOptionalTrimmedString(entry.package);
    if (!pkg) continue;
    out.push({ package: pkg });
  }
  return out.length > 0 ? out : undefined;
}

function normalizePluginExternalDependencies(
  value: unknown,
): PluginExternalDependency[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PluginExternalDependency[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const name = normalizeOptionalTrimmedString(entry.name);
    const check = normalizeOptionalTrimmedString(entry.check);
    if (!name || !check) continue;
    const installHint =
      normalizeOptionalTrimmedString(entry.installHint) ||
      normalizeOptionalTrimmedString(entry.install);
    const installUrl = normalizeOptionalTrimmedString(entry.installUrl);
    out.push({
      name,
      check,
      ...(installHint ? { installHint } : {}),
      ...(installUrl ? { installUrl } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function normalizePluginBinaryRequirements(
  value: unknown,
): PluginBinaryRequirement[] {
  if (!Array.isArray(value)) return [];
  const out: PluginBinaryRequirement[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') {
      const name = normalizeOptionalTrimmedString(entry);
      if (!name) continue;
      out.push({ name });
      continue;
    }
    if (!isRecord(entry)) continue;
    const name = normalizeOptionalTrimmedString(entry.name);
    if (!name) continue;
    const configKey = normalizeOptionalTrimmedString(entry.configKey);
    const installHint = normalizeOptionalTrimmedString(entry.installHint);
    const installUrl = normalizeOptionalTrimmedString(entry.installUrl);
    out.push({
      name,
      ...(configKey ? { configKey } : {}),
      ...(installHint ? { installHint } : {}),
      ...(installUrl ? { installUrl } : {}),
    });
  }
  return out;
}

function normalizePluginConfigUiHints(
  value: unknown,
): Record<string, PluginConfigUiHint> | undefined {
  if (!isRecord(value)) return undefined;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => isRecord(entry))
      .map(([key, entry]) => {
        const hint = entry as Record<string, unknown>;
        return [
          key,
          {
            label: normalizeOptionalTrimmedString(hint.label),
            placeholder: normalizeOptionalTrimmedString(hint.placeholder),
            help: normalizeOptionalTrimmedString(hint.help),
          },
        ];
      }),
  );
}

function toPluginConfigEntries(
  config: RuntimeConfig,
): RuntimePluginConfigEntryLike[] {
  const raw = (
    config as RuntimeConfig & {
      plugins?: { list?: RuntimePluginConfigEntryLike[] };
    }
  ).plugins?.list;
  if (!Array.isArray(raw)) return [];
  return raw;
}

function normalizeManifest(input: unknown): PluginManifest {
  if (!isRecord(input)) {
    throw new Error('Plugin manifest must be a YAML object.');
  }

  const id = normalizeOptionalTrimmedString(input.id);
  if (!id) {
    throw new Error('Plugin manifest is missing `id`.');
  }
  const credentials = normalizeStringArray(input.credentials);

  return {
    id,
    name: normalizeOptionalTrimmedString(input.name),
    version: normalizeOptionalTrimmedString(input.version),
    description: normalizeOptionalTrimmedString(input.description),
    kind: normalizePluginKind(input.kind),
    memoryProvider: input.memoryProvider === true ? true : undefined,
    author: normalizeOptionalTrimmedString(input.author),
    entrypoint: normalizeOptionalTrimmedString(input.entrypoint),
    requires: isRecord(input.requires)
      ? {
          bins: normalizePluginBinaryRequirements(input.requires.bins),
          env: normalizeStringArray(input.requires.env),
          node: normalizeOptionalTrimmedString(input.requires.node),
        }
      : undefined,
    credentials: credentials.length > 0 ? credentials : undefined,
    install: normalizePluginInstallSpecs(input.install),
    pipDependencies: normalizePluginPackageDependencies(
      input.pipDependencies ?? input.pip_dependencies,
    ),
    nodeDependencies: normalizePluginPackageDependencies(
      input.nodeDependencies ?? input.node_dependencies,
    ),
    externalDependencies: normalizePluginExternalDependencies(
      input.externalDependencies ?? input.external_dependencies,
    ),
    configSchema: isRecord(input.configSchema)
      ? (input.configSchema as PluginConfigSchema)
      : undefined,
    configUiHints: normalizePluginConfigUiHints(input.configUiHints),
    cliCommands: normalizeManifestCliCommands(id, input.cliCommands),
    commands: normalizeManifestCommands(id, input.commands),
  };
}

export function loadPluginManifest(manifestPath: string): PluginManifest {
  const raw = fs.readFileSync(manifestPath, 'utf-8');
  return normalizeManifest(parseYaml(raw) as unknown);
}

function resolvePluginEntrypoint(
  dir: string,
  manifest: PluginManifest,
): string {
  const candidates = [
    ...(manifest.entrypoint ? [manifest.entrypoint] : []),
    ...DEFAULT_ENTRYPOINT_CANDIDATES,
  ];

  for (const candidate of candidates) {
    const absolute = path.resolve(dir, candidate);
    if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) {
      return absolute;
    }
  }

  throw new Error(
    `Plugin "${manifest.id}" has no entrypoint. Expected one of: ${candidates.join(', ')}`,
  );
}

/** Discovery only reports skipped plugins; callers pick the log level. */
type DiscoveryLogger = {
  warn: (details: Record<string, unknown>, message: string) => void;
};

export interface PluginDiscoveryOptions {
  homeDir: string;
  cwd: string;
  includeProjectPlugins: boolean;
  logger: DiscoveryLogger;
}

export function discoverPlugins(
  config: RuntimeConfig,
  options: PluginDiscoveryOptions,
): PluginCandidate[] {
  const configuredEntries = toPluginConfigEntries(config);
  const configuredOrder = new Map<string, number>();
  configuredEntries.forEach((entry, index) => {
    if (!entry.enabled) return;
    const id = String(entry.id || '').trim();
    if (!id || configuredOrder.has(id)) return;
    configuredOrder.set(id, index);
  });
  const discovered = new Map<string, PluginCandidate>();
  for (const candidate of scanDirectory(
    path.join(options.homeDir, 'plugins'),
    'home',
    options.logger,
  )) {
    if (!discovered.has(candidate.id)) discovered.set(candidate.id, candidate);
  }
  for (const candidate of options.includeProjectPlugins
    ? scanDirectory(
        path.join(options.cwd, '.hybridclaw', 'plugins'),
        'project',
        options.logger,
      )
    : []) {
    if (!discovered.has(candidate.id)) discovered.set(candidate.id, candidate);
  }

  // Skill loads run this every turn: read a configured bundled plugin's own
  // `plugins/<id>` first, and scan every bundled manifest only when a
  // bundled plugin's directory is not named after its id.
  let bundledById: Map<string, PluginCandidate> | null = null;
  const findBundled = (id: string): PluginCandidate | undefined => {
    const bundledRoot = resolveInstallPath('plugins');
    const direct = path.join(bundledRoot, id);
    // A configured id is not validated as a path; only look at direct children.
    if (
      path.dirname(direct) === bundledRoot &&
      fs.existsSync(path.join(direct, MANIFEST_FILE_NAME))
    ) {
      try {
        const candidate = scanPluginDir(direct, 'bundled');
        if (candidate.id === id) return candidate;
      } catch {
        // The full scan below logs why this directory is invalid.
      }
    }
    if (!bundledById) {
      bundledById = new Map();
      for (const candidate of scanDirectory(
        resolveInstallPath('plugins'),
        'bundled',
        options.logger,
      )) {
        if (!bundledById.has(candidate.id))
          bundledById.set(candidate.id, candidate);
      }
    }
    return bundledById.get(id);
  };

  const selected = new Map<string, PluginCandidate>(discovered);
  for (const entry of configuredEntries) {
    if (!entry.enabled) {
      selected.delete(entry.id);
      continue;
    }
    try {
      let candidate: PluginCandidate | undefined;
      if (entry.path) {
        candidate = scanPluginDir(
          path.resolve(options.cwd, entry.path),
          'config',
        );
        if (candidate.id !== entry.id) {
          throw new Error(
            `Configured plugin id "${entry.id}" did not match manifest id "${candidate.id}".`,
          );
        }
      } else {
        candidate = discovered.get(entry.id) ?? findBundled(entry.id);
      }
      if (!candidate) {
        options.logger.warn(
          { pluginId: entry.id, sourcePath: entry.path || null },
          'Configured plugin was not found',
        );
        continue;
      }
      selected.set(entry.id, {
        ...candidate,
        enabled: true,
        config: structuredClone(entry.config || {}),
      });
    } catch (error) {
      options.logger.warn(
        { pluginId: entry.id, sourcePath: entry.path || null, error },
        'Failed to discover configured plugin',
      );
    }
  }
  return [...selected.values()].sort((left, right) =>
    comparePluginCandidates(left, right, configuredOrder),
  );
}

function scanDirectory(
  dir: string,
  source: PluginCandidate['source'],
  logger: DiscoveryLogger,
): PluginCandidate[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((entry) => path.join(dir, entry.name));
  const out: PluginCandidate[] = [];
  for (const entry of entries) {
    if (!fs.existsSync(path.join(entry, MANIFEST_FILE_NAME))) continue;
    try {
      out.push(scanPluginDir(entry, source));
    } catch (error) {
      logger.warn(
        { pluginDir: entry, source, error },
        'Skipping invalid plugin directory',
      );
    }
  }
  return out;
}

function scanPluginDir(
  dir: string,
  source: PluginCandidate['source'],
): PluginCandidate {
  const manifestPath = path.join(dir, MANIFEST_FILE_NAME);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing ${MANIFEST_FILE_NAME}`);
  }
  const manifest = loadPluginManifest(manifestPath);
  const entrypoint = resolvePluginEntrypoint(dir, manifest);
  return {
    id: manifest.id,
    dir,
    entrypoint,
    manifestPath,
    manifest,
    source,
    enabled: true,
    config: {},
  };
}

// The plugin manager already warns about broken plugin dirs at startup;
// callers outside it (skill loads run every turn) log those at debug.
const quietDiscoveryLogger: DiscoveryLogger = {
  warn: (details, message) => logger.debug(details, message),
};

/**
 * The plugins the gateway's plugin manager selects for `config`, with its
 * home dir and cwd, for callers that need the set without loading plugins.
 */
export function discoverEnabledPlugins(
  config: RuntimeConfig = getRuntimeConfig(),
): PluginCandidate[] {
  return discoverPlugins(config, {
    homeDir: DEFAULT_RUNTIME_HOME_DIR,
    cwd: process.cwd(),
    includeProjectPlugins: true,
    logger: quietDiscoveryLogger,
  });
}
