/**
 * Execute the browser CLI and return its structured result. Private fills
 * travel on stdin, and only their outcome crosses back to the tool layer.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { asRecord } from '@hybridclaw/shared/primitive-values';

const execFileAsync = promisify(execFile);

export async function runAgentBrowserCommand(params: {
  executable: string;
  runnerArgs: string[];
  command: string;
  commandArgs: string[];
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  privateInput?: boolean;
}): Promise<{ success: boolean; data?: unknown; error?: string }> {
  const {
    executable,
    runnerArgs,
    command,
    commandArgs,
    timeoutMs,
    env,
    privateInput,
  } = params;
  const args = [
    ...runnerArgs,
    '--json',
    ...(privateInput ? ['batch', '--bail'] : [command, ...commandArgs]),
  ];
  try {
    const execution = execFileAsync(executable, args, {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env,
    });
    if (privateInput) {
      // The browser accepts a JSON batch on stdin. Avoid process arguments and
      // discard the batch output, which can echo its input.
      execution.child.stdin?.on('error', () => {});
      execution.child.stdin?.end(JSON.stringify([[command, ...commandArgs]]));
    }
    const { stdout, stderr } = await execution;
    if (privateInput) {
      const results: unknown = JSON.parse(stdout);
      if (
        asRecord(Array.isArray(results) ? results[0] : null)?.success !== true
      ) {
        throw new Error('Browser fill failed.');
      }
      return { success: true };
    }

    const output = String(stdout || '').trim();
    if (!output) {
      if (stderr?.trim()) {
        return { success: false, error: stderr.trim() };
      }
      return { success: true, data: {} };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(output);
    } catch {
      return { success: true, data: { raw: output } };
    }

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const parsedRecord = parsed as Record<string, unknown>;
      if (parsedRecord.success === false) {
        return {
          success: false,
          error: String(parsedRecord.error || 'browser command failed'),
        };
      }
      if ('data' in parsedRecord) {
        return { success: true, data: parsedRecord.data };
      }
    }
    return { success: true, data: parsed };
  } catch (err: unknown) {
    if (privateInput) {
      return {
        success: false,
        error: 'The browser could not fill the sign-in field.',
      };
    }
    const errorRecord = err as {
      stderr?: unknown;
      stdout?: unknown;
      code?: unknown;
      message?: unknown;
    };
    const stderr =
      typeof errorRecord.stderr === 'string' ? errorRecord.stderr.trim() : '';
    const stdout =
      typeof errorRecord.stdout === 'string' ? errorRecord.stdout.trim() : '';
    const timeoutHint =
      errorRecord.code === 'ETIMEDOUT' ||
      /timed out/i.test(String(errorRecord.message || ''))
        ? ` (timeout ${timeoutMs}ms)`
        : '';
    const msg = stderr || stdout || String(errorRecord.message || err);
    return {
      success: false,
      error: `browser command failed${timeoutHint}: ${msg}`,
    };
  }
}
