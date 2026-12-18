/**
 * A `memory` append as a flush run reports it. The memory tool itself writes
 * the note under `workspace`, and its own output is the execution's result,
 * so a change to that output reaches every test that verifies a flush.
 */
import path from 'node:path';
import { runMemoryWrite } from '../../container/src/tools/memory-write.js';
import type { ToolExecution } from '../../src/types/execution.js';

export async function appendWithMemoryTool(
  workspace: string,
  relativePath: string,
  content: string,
): Promise<ToolExecution> {
  const args = { action: 'append', file_path: relativePath, content };
  const run = await runMemoryWrite(
    'append',
    relativePath,
    path.join(workspace, relativePath),
    args,
    'test-session',
  );
  return {
    name: 'memory',
    arguments: JSON.stringify(args),
    result: run.output,
    durationMs: 1,
    isError: run.isError,
  };
}
