/**
 * Operator control lives outside workspaces and is shared by all sessions.
 * Only the local CLI changes it. This does not revoke already dispatched work
 * or switch a chat to disposable dry-run storage.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  writeFileAtomic,
  writeFileAtomicExclusive,
} from '@hybridclaw/shared/atomic-write';
import { modePath, readOnlyEnabled } from '@hybridclaw/shared/dispatch-mode';
import { DEFAULT_RUNTIME_HOME_DIR } from '../config/runtime-paths.js';

const dir = path.join(DEFAULT_RUNTIME_HOME_DIR, 'dispatch');
export const containerDispatchDir = '/hybridclaw-dispatch';

let initialized = false;
export function ensureDispatchDir(): string {
  if (!initialized && fs.mkdirSync(dir, { recursive: true, mode: 0o700 })) {
    // Never overwrite an operator racing first startup.
    try {
      writeFileAtomicExclusive(modePath(dir), 'off', { mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  if (!fs.lstatSync(dir).isDirectory())
    throw new Error('Invalid gateway dispatch directory.');
  initialized = true;
  return dir;
}

export function isGatewayReadOnly(): boolean {
  try {
    return readOnlyEnabled(ensureDispatchDir());
  } catch {
    return true;
  }
}

export function requireGatewayWrites(): void {
  if (isGatewayReadOnly()) throw new Error('Gateway is read-only.');
}

export function gatewayReadOnlyCommand(args: string[]): void {
  const [mode] = args;
  if (args.length !== 1 || !['on', 'off', 'status'].includes(mode))
    throw new Error('Usage: hybridclaw gateway read-only on|off|status');
  if (mode !== 'status')
    writeFileAtomic(modePath(ensureDispatchDir()), mode, { mode: 0o600 });
  console.log(`Gateway read-only: ${isGatewayReadOnly() ? 'on' : 'off'}`);
}
