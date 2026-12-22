/**
 * Owns config.json reads and replacement writes. Each write checks the on-disk
 * schema again before replacing the file and recording the revision.
 * Runtime config normalization and in-memory state live in runtime-config.ts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@hybridclaw/shared/atomic-write';
import { errorMessage } from '@hybridclaw/shared/errors';
import { isRecord } from '../utils/type-guards.js';
import {
  type RuntimeConfigChangeMeta,
  syncRuntimeConfigRevisionState,
} from './runtime-config-revisions.js';
import { DEFAULT_RUNTIME_HOME_DIR } from './runtime-paths.js';

export const CONFIG_FILE_NAME = 'config.json';
export const CONFIG_PATH = path.join(
  DEFAULT_RUNTIME_HOME_DIR,
  CONFIG_FILE_NAME,
);

// 42: audit keeps truncated tool results unless `full` is chosen again.
// 43: the session budget follows the model's context window unless capped again.
// 44: realtime voice moves off the models OpenAI shuts down on 2027-01-20.
// 45: the stock EU flavour uses Mistral 5 with Melious fallback.
export const CONFIG_VERSION = 45;

export class UnsupportedConfigSchemaError extends Error {
  constructor(version: number) {
    super(
      `Config schema v${version} is newer than this HybridClaw supports (v${CONFIG_VERSION}). Upgrade HybridClaw to use this schema.`,
    );
    this.name = 'UnsupportedConfigSchemaError';
  }
}

export function readConfigSchemaVersion(source: unknown): number | null {
  return isRecord(source) &&
    typeof source.version === 'number' &&
    Number.isFinite(source.version)
    ? source.version
    : null;
}

export function requireSupportedConfigSchema(version: number | null): void {
  if (version !== null && version > CONFIG_VERSION) {
    throw new UnsupportedConfigSchemaError(version);
  }
}

export function readConfigFile(): string | null {
  try {
    return fs.readFileSync(CONFIG_PATH, 'utf-8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return null;
    throw error;
  }
}

export function writeSerializedConfigFile(
  nextText: string,
  meta?: RuntimeConfigChangeMeta,
): boolean {
  const currentText = readConfigFile();
  if (currentText === nextText) return false;
  if (currentText !== null) {
    let current: unknown;
    try {
      current = JSON.parse(currentText);
    } catch (error) {
      // Full saves and restores can repair invalid JSON.
      if (!(error instanceof SyntaxError)) throw error;
    }
    requireSupportedConfigSchema(readConfigSchemaVersion(current));
  }

  writeFileAtomic(CONFIG_PATH, nextText, { mode: 0o600 });
  try {
    syncRuntimeConfigRevisionState(CONFIG_PATH, meta, {
      exists: true,
      content: nextText,
    });
  } catch (err) {
    console.warn(
      `[runtime-config] revision sync failed after save: ${errorMessage(err)}`,
    );
  }
  return true;
}
