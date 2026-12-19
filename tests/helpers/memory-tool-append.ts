/**
 * A `memory` write as a run reports it. The memory tool itself writes the
 * note under `workspace`, and its own output is the execution's result, so a
 * change to that output reaches every test that reads it.
 */
import path from 'node:path';
import { runMemoryWrite } from '../../container/src/tools/memory-write.js';
import type { ToolExecution } from '../../src/types/execution.js';

export async function writeWithMemoryTool(
  workspace: string,
  args: { action: string; file_path: string } & Record<string, unknown>,
): Promise<ToolExecution> {
  const run = await runMemoryWrite(
    args.action,
    args.file_path,
    path.join(workspace, args.file_path),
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

export function appendWithMemoryTool(
  workspace: string,
  relativePath: string,
  content: string,
): Promise<ToolExecution> {
  return writeWithMemoryTool(workspace, {
    action: 'append',
    file_path: relativePath,
    content,
  });
}
