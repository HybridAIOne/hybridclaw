import path from 'node:path';

import { DATA_DIR } from '../../config/config.js';
import { isFileInsideRoot } from '../../security/media-paths.js';

export const DISCORD_SEND_WORKSPACE_ROOT_DISPLAY = '/workspace';
export const DISCORD_SEND_MEDIA_ROOT_DISPLAY = '/discord-media-cache';
export const DISCORD_SEND_MEDIA_ROOT_HOST_DIR = path.resolve(
  path.join(DATA_DIR, 'discord-media-cache'),
);

/** The host file a tool may send; null when it is missing or outside the roots. */
export function resolveDiscordLocalFileForSend(params: {
  filePath: string;
  sessionWorkspaceRoot?: string | null;
  mediaCacheRoot: string;
}): string | null {
  const input = String(params.filePath || '').trim();
  if (!input) return null;

  const normalized = path.posix.normalize(input.replace(/\\/g, '/'));
  const workspaceRoot = params.sessionWorkspaceRoot
    ? path.resolve(params.sessionWorkspaceRoot)
    : null;
  // `C:\\…` is absolute on Windows only.
  if (!path.posix.isAbsolute(normalized) && !path.isAbsolute(input)) {
    if (!workspaceRoot) return null;
    const filePath = path.resolve(workspaceRoot, normalized);
    return isFileInsideRoot(filePath, workspaceRoot) ? filePath : null;
  }

  const roots = [
    { display: DISCORD_SEND_WORKSPACE_ROOT_DISPLAY, root: workspaceRoot },
    {
      display: DISCORD_SEND_MEDIA_ROOT_DISPLAY,
      root: path.resolve(params.mediaCacheRoot),
    },
  ];
  for (const { display, root } of roots) {
    if (!root) continue;
    const candidates = [path.resolve(input)];
    if (normalized.startsWith(`${display}/`)) {
      candidates.unshift(path.join(root, normalized.slice(display.length)));
    }
    const found = candidates.find((file) => isFileInsideRoot(file, root));
    if (found) return found;
  }
  return null;
}
