/**
 * Turns an MCP tool call that has a view (`ToolRunResult.mcpApp`) into the
 * reply artifact a client draws: one JSON file under `mcp-apps/`. The tool's
 * text output stays as it is, and a call whose artifact cannot be written is
 * still a successful call. Not the view itself: a client reads its document
 * from the server through the gateway (`src/mcp/app-requests.ts`).
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { errorMessage } from '@hybridclaw/shared/errors';
import { MCP_APP_ARTIFACT_MIME_TYPE } from '@hybridclaw/shared/mcp-apps';
import { WORKSPACE_ROOT_DISPLAY } from '../runtime-paths.js';
import type { ToolRunResult } from '../types.js';

// 1 MiB of arguments and result per call (agent call, 2026-12-10, pending
// owner review): a client loads the file whole before it shows the view.
const MCP_APP_ARTIFACT_MAX_BYTES = 1_048_576;

// A view is the runtime's to name: a tool's own output cannot call a file one.
export function withoutMcpAppArtifacts<T extends { mimeType: string }>(
  artifacts: T[],
): T[] {
  return artifacts.filter(
    (artifact) =>
      artifact.mimeType.toLowerCase() !== MCP_APP_ARTIFACT_MIME_TYPE,
  );
}

export function withMcpAppArtifact(
  run: ToolRunResult,
  writeFile: (relativePath: string, contents: string) => void,
): ToolRunResult {
  const { mcpApp, ...rest } = run;
  if (!mcpApp) return run;
  const contents = JSON.stringify(mcpApp);
  if (Buffer.byteLength(contents) > MCP_APP_ARTIFACT_MAX_BYTES) return rest;
  const slug =
    mcpApp.tool
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'app';
  // Each call gets its own file, so an earlier reply keeps what it showed.
  const hash = createHash('sha256').update(contents).digest('hex').slice(0, 8);
  const relativePath = `mcp-apps/${slug}-${hash}.json`;
  try {
    writeFile(relativePath, contents);
  } catch (error) {
    console.error(
      `[mcp:${mcpApp.server}] could not write the app artifact: ${errorMessage(error)}`,
    );
    return rest;
  }
  return {
    ...rest,
    artifacts: [
      {
        path: path.posix.join(WORKSPACE_ROOT_DISPLAY, relativePath),
        filename: `${slug}.json`,
        mimeType: MCP_APP_ARTIFACT_MIME_TYPE,
      },
    ],
  };
}
