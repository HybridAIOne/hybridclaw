/**
 * File-based IPC between the gateway and the agent process: per request, one
 * input and one reply file (`output-<requestId>.json`, named in
 * `packages/shared/src/ipc-output-files.ts`) in the session's `ipc/` dir; auth
 * material from the first stdin request is never written to disk. Directory
 * notifications only wake readers; periodic disk checks cover missed events.
 *
 * Follow-up inputs live in a directory the agent's own tools can reach, so
 * `writeInput` wraps each one in an authenticity envelope keyed by the
 * per-worker secret the agent holds from stdin (packages/shared/src/
 * ipc-input-auth.ts). Health input carries only a liveness nonce and never
 * drives a turn, so it is written plain.
 *
 * `readOutput` always settles, with the reply to its own request id, a
 * timeout, or an interrupt, so a stopped agent's late reply never answers a
 * later request. Replies must be bounded, regular files opened without following
 * links, and their reply shapes are validated before use. An interrupted read
 * keeps validated tool history and known usage flushed during shutdown.
 * `worker-runner.ts` and its sandbox strategies own worker startup and shutdown.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ExecutionDeadline } from '@hybridclaw/contracts/agent-io';
import {
  ExecutionDeadlineError,
  normalizePositiveTimeoutMs,
  resolveExecutionDeadline,
} from '@hybridclaw/shared/execution-deadline';
import {
  encodeAuthenticatedInput,
  IPC_MAC_PURPOSES,
} from '@hybridclaw/shared/ipc-input-auth';
import {
  ipcOutputFileName,
  isIpcOutputFileName,
} from '@hybridclaw/shared/ipc-output-files';
import {
  createIpcWakeup,
  IPC_RECONCILE_INTERVAL_MS,
  type IpcWakeup,
} from '@hybridclaw/shared/ipc-wakeup';
import { isSteerInboxEntryName } from '@hybridclaw/shared/steer-inbox';
import { resolveAgentWorkspaceId } from '../agents/agent-registry.js';
import { safeWorkspaceName } from '../agents/agent-workspace-name.js';
import { CONTAINER_MAX_OUTPUT_SIZE, DATA_DIR } from '../config/config.js';
import { mlxRelayHeaders } from '../inference/mlx-relay.js';
import { logger } from '../logger.js';
import type { ContainerInput, ContainerOutput } from '../types/container.js';
import { TASK_MODEL_KEYS } from '../types/models.js';
import { sessionDirectoryName } from '../utils/session-directory.js';
import { isContainerOutput } from './ipc-output-validation.js';

/**
 * Get session directory, creating it if needed.
 */
function sessionDir(sessionId: string): string {
  const safe = sessionDirectoryName(sessionId);
  const dir = path.join(DATA_DIR, 'sessions', safe);
  return dir;
}

function ipcDir(sessionId: string): string {
  return path.join(sessionDir(sessionId), 'ipc');
}

function ipcFilePath(sessionId: string, filename: string): string {
  return path.join(ipcDir(sessionId), filename);
}

function agentDir(agentId: string): string {
  return path.join(
    DATA_DIR,
    'agents',
    safeWorkspaceName(resolveAgentWorkspaceId(agentId)),
  );
}

// Each redactor drops the secret-bearing fields by destructuring them out and
// rebuilding from the rest, rather than spreading the source and overwriting.
// The follow-up file the agent verifies then carries no credential values at
// all — the agent reuses the ones it received on stdin — which also keeps
// credentials out of the input that `writeInput` authenticates. The one
// exception is a per-turn MLX relay id (`mlxRelayHeaders`): it is new every
// turn, so the worker cannot reuse the one it got on stdin.

function redactTaskModelSecrets(
  taskModels: ContainerInput['taskModels'],
): ContainerInput['taskModels'] | undefined {
  const redacted: NonNullable<ContainerInput['taskModels']> = {};
  for (const key of TASK_MODEL_KEYS) {
    const taskModel = taskModels?.[key];
    if (!taskModel) continue;
    const {
      apiKey: _apiKey,
      requestHeaders: _requestHeaders,
      ...routing
    } = taskModel;
    redacted[key] = {
      ...routing,
      apiKey: '',
      requestHeaders: mlxRelayHeaders(taskModel),
    };
  }
  return Object.keys(redacted).length > 0 ? redacted : undefined;
}

function redactWebSearchSecrets(
  webSearch: ContainerInput['webSearch'],
): ContainerInput['webSearch'] | undefined {
  if (!webSearch) return undefined;
  const {
    braveApiKey: _brave,
    perplexityApiKey: _perplexity,
    tavilyApiKey: _tavily,
    ...rest
  } = webSearch;
  return { ...rest };
}

function buildRedactedInput(input: ContainerInput): ContainerInput {
  // Credentials are established once on stdin and remembered by the worker; a
  // change to any of them re-spawns the worker (they are part of its signature)
  // with a fresh stdin payload, so follow-up files never need to carry them.
  const {
    apiKey: _apiKey,
    ipcAuthSecret: _ipcAuthSecret,
    requestHeaders: _requestHeaders,
    gatewayApiToken: _gatewayApiToken,
    runtimeEnv: _runtimeEnv,
    taskModels,
    webSearch,
    ...rest
  } = input;
  return {
    ...rest,
    apiKey: '',
    requestHeaders: mlxRelayHeaders(input),
    taskModels: redactTaskModelSecrets(taskModels),
    webSearch: redactWebSearchSecrets(webSearch),
  };
}

export function agentWorkspaceDir(agentId: string): string {
  return path.join(agentDir(agentId), 'workspace');
}

/**
 * Ensure session directories exist (IPC only).
 */
export function ensureSessionDirs(sessionId: string): void {
  fs.mkdirSync(ipcDir(sessionId), { recursive: true });
}

/**
 * Ensure agent workspace directory exists.
 */
export function ensureAgentDirs(agentId: string): void {
  fs.mkdirSync(agentWorkspaceDir(agentId), { recursive: true });
}

/**
 * Write a follow-up input for the container agent.
 *
 * The file lives in a directory the agent's own tools can reach, so every input
 * is wrapped in an authenticity envelope keyed by the per-worker `authSecret`
 * the agent received on stdin (see packages/shared/src/ipc-input-auth.ts). The
 * agent rejects any input.json it cannot verify, so a follow-up forged by the
 * agent never becomes a turn.
 *
 * The body carries no credentials: `buildRedactedInput` drops them, and the
 * agent reuses the ones it received on stdin. A credential change re-spawns the
 * worker with a fresh stdin payload.
 */
export function writeInput(
  sessionId: string,
  input: ContainerInput,
  opts: { authSecret: string },
): string {
  const inputPath = ipcFilePath(sessionId, 'input.json');
  const body = JSON.stringify(buildRedactedInput(input));
  fs.writeFileSync(
    inputPath,
    encodeAuthenticatedInput(opts.authSecret, body, IPC_MAC_PURPOSES.input),
    { mode: 0o600 },
  );
  logger.debug({ sessionId, path: inputPath }, 'Wrote IPC input');
  return inputPath;
}

/**
 * Removes the follow-up input the worker has not read. The agent unlinks
 * `input.json` when it takes a request, so `true` proves the turn never
 * reached it; call only once the worker has exited.
 */
export function withdrawUnreadInput(sessionId: string): boolean {
  try {
    fs.unlinkSync(ipcFilePath(sessionId, 'input.json'));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function writeHealthInput(
  sessionId: string,
  input: ContainerInput,
): string {
  const inputPath = ipcFilePath(sessionId, 'health-input.json');
  const toWrite = buildRedactedInput(input);
  fs.writeFileSync(inputPath, JSON.stringify(toWrite), {
    mode: 0o600,
  });
  logger.debug({ sessionId, path: inputPath }, 'Wrote IPC health input');
  return inputPath;
}

/**
 * Read output on directory wakeups, reconciling from disk periodically until
 * the file appears, the idle timeout expires, or the hard deadline is reached.
 */
export function interruptedAgentOutput(reason?: unknown): ContainerOutput {
  return {
    status: 'error',
    result: null,
    toolsUsed: [],
    error:
      reason instanceof ExecutionDeadlineError
        ? reason.message
        : 'Interrupted by user.',
  };
}

/**
 * Shared activity tracker that callers can update to reset the read timeout.
 * Create one via {@link createActivityTracker} and pass it to {@link readOutput}.
 * Call {@link ActivityTracker.notify} whenever the agent shows progress
 * (text deltas, tool progress, etc.) so the idle deadline keeps extending.
 * {@link readOutput} still enforces a hard wall-clock timeout.
 */
export interface ActivityTracker {
  /** Millisecond timestamp of the most recent activity. */
  lastActivityMs: number;
  /** Call this to record activity and reset the timeout deadline. */
  notify(): void;
}

export function createActivityTracker(): ActivityTracker {
  const tracker: ActivityTracker = {
    lastActivityMs: Date.now(),
    notify() {
      tracker.lastActivityMs = Date.now();
    },
  };
  return tracker;
}

export const AGENT_OUTPUT_TIMEOUT_PREFIX = 'Timeout waiting for agent output';
const ACTIVITY_HARD_TIMEOUT_MULTIPLIER = 4;
// 2s (agent call, 2026-09-26, pending owner review): the agent writes its
// SIGTERM output synchronously and `docker stop` signals well within this, so
// the wait only runs out when no output is coming. It caps how long collecting
// tool history can delay an interrupt.
const INTERRUPTED_OUTPUT_GRACE_MS = 2_000;

type OutputReadOptions = ExecutionDeadline & {
  signal?: AbortSignal;
  activity?: ActivityTracker;
  maxWallClockMs?: number | null;
  terminalError?: () => string | null;
};

export async function readOutput(
  sessionId: string,
  requestId: string,
  timeoutMs: number | null | undefined,
  opts?: OutputReadOptions,
): Promise<ContainerOutput> {
  return readOutputFile(
    sessionId,
    [ipcOutputFileName(requestId)],
    timeoutMs,
    opts,
  );
}

async function readOutputFile(
  sessionId: string,
  filenames: readonly string[],
  timeoutMs: number | null | undefined,
  opts?: OutputReadOptions,
): Promise<ContainerOutput> {
  const outputPaths = filenames.map((filename) =>
    ipcFilePath(sessionId, filename),
  );
  const signal = opts?.signal;
  const activity = opts?.activity;

  const start = Date.now();
  // Seed the tracker so the initial deadline starts now.
  if (activity) activity.lastActivityMs = start;
  const idleTimeoutMs = normalizePositiveTimeoutMs(timeoutMs);
  const requestedWallClockMs = normalizePositiveTimeoutMs(opts?.maxWallClockMs);
  const derivedWallClockMs =
    idleTimeoutMs === null
      ? null
      : idleTimeoutMs * (activity ? ACTIVITY_HARD_TIMEOUT_MULTIPLIER : 1);
  const hardTimeoutMs = requestedWallClockMs ?? derivedWallClockMs;
  const hardDeadline =
    resolveExecutionDeadline(
      hardTimeoutMs,
      opts?.executionDeadlineAtMs,
      start,
    ) ?? Number.POSITIVE_INFINITY;

  if (signal?.aborted) return interruptedAgentOutput(signal.reason);

  const wakeup = createIpcWakeup(ipcDir(sessionId));
  try {
    while (true) {
      const now = Date.now();
      const idleDeadline =
        idleTimeoutMs === null
          ? Number.POSITIVE_INFINITY
          : (activity ? activity.lastActivityMs : start) + idleTimeoutMs;
      if (signal?.aborted) {
        return await collectInterruptedOutput(
          sessionId,
          outputPaths,
          wakeup,
          opts?.terminalError,
          signal.reason,
        );
      }
      if (now >= hardDeadline) {
        return {
          status: 'error',
          result: null,
          toolsUsed: [],
          error:
            opts?.executionDeadlineAtMs !== undefined &&
            now >= opts.executionDeadlineAtMs
              ? `${AGENT_OUTPUT_TIMEOUT_PREFIX}: ${new ExecutionDeadlineError().message}`
              : idleTimeoutMs === null
                ? `${AGENT_OUTPUT_TIMEOUT_PREFIX} after ${hardTimeoutMs}ms total`
                : `${AGENT_OUTPUT_TIMEOUT_PREFIX} after ${hardTimeoutMs}ms total (${idleTimeoutMs}ms inactivity window)`,
        };
      }
      if (now >= idleDeadline) break;

      const output = readOutputFiles(sessionId, outputPaths);
      if (output) return output;
      const terminalError = opts?.terminalError?.();
      if (terminalError) {
        return {
          status: 'error',
          result: null,
          toolsUsed: [],
          error: terminalError,
        };
      }
      const waitMs = Math.max(
        1,
        Math.min(
          IPC_RECONCILE_INTERVAL_MS,
          idleDeadline - now,
          hardDeadline - now,
        ),
      );
      const aborted = await wakeup.wait(waitMs, signal);
      if (aborted) {
        return await collectInterruptedOutput(
          sessionId,
          outputPaths,
          wakeup,
          opts?.terminalError,
          signal?.reason,
        );
      }
    }

    return {
      status: 'error',
      result: null,
      toolsUsed: [],
      error: `${AGENT_OUTPUT_TIMEOUT_PREFIX} after ${idleTimeoutMs}ms`,
    };
  } finally {
    wakeup.close();
  }
}

/** One look at the reply files: parsed output, an invalid-file error, or null. */
function readOutputFiles(
  sessionId: string,
  outputPaths: readonly string[],
): ContainerOutput | null {
  for (const outputPath of outputPaths) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(
        outputPath,
        fs.constants.O_RDONLY |
          fs.constants.O_NOFOLLOW |
          fs.constants.O_NONBLOCK,
      );
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > CONTAINER_MAX_OUTPUT_SIZE) {
        throw new Error('Output must be a regular file within the size limit');
      }
      // Read the opened inode, never reopen the worker-controlled pathname.
      // One extra byte detects growth without allowing an unbounded read.
      const buffer = Buffer.alloc(stat.size + 1);
      let bytes = 0;
      while (bytes < buffer.length) {
        const read = fs.readSync(
          fd,
          buffer,
          bytes,
          buffer.length - bytes,
          bytes,
        );
        if (read === 0) break;
        bytes += read;
      }
      const named = fs.lstatSync(outputPath);
      if (
        bytes !== stat.size ||
        !named.isFile() ||
        named.dev !== stat.dev ||
        named.ino !== stat.ino ||
        named.size !== stat.size
      ) {
        throw new Error('Output file changed while reading');
      }
      const output: unknown = JSON.parse(buffer.toString('utf8', 0, bytes));
      if (!isContainerOutput(output)) {
        fs.unlinkSync(outputPath);
        return {
          status: 'error',
          result: null,
          toolsUsed: [],
          error: 'Invalid agent output payload',
        };
      }
      fs.unlinkSync(outputPath);
      logger.debug({ sessionId }, 'Read IPC output');
      return output;
    } catch (err) {
      if (
        (err as NodeJS.ErrnoException).code === 'ENOENT' ||
        err instanceof SyntaxError
      ) {
        // Missing or partially written JSON can become ready on the next wakeup.
        logger.debug({ sessionId }, 'Output file not ready, retrying');
        continue;
      }
      logger.warn({ sessionId }, 'Rejected unsafe or unreadable IPC output');
      return {
        status: 'error',
        result: null,
        toolsUsed: [],
        error:
          'Invalid agent output file: expected a stable regular file within the size limit',
      };
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return null;
}

/**
 * The stopped agent flushes the tool calls it already ran (see
 * container/src/shutdown-output.ts). Keep history and known usage: the turn stays
 * interrupted, and its late results and side effects are not honored.
 */
async function collectInterruptedOutput(
  sessionId: string,
  outputPaths: readonly string[],
  wakeup: IpcWakeup,
  terminalError?: () => string | null,
  reason?: unknown,
): Promise<ContainerOutput> {
  const deadline = Date.now() + INTERRUPTED_OUTPUT_GRACE_MS;
  while (true) {
    const late = readOutputFiles(sessionId, outputPaths);
    if (late) {
      return {
        ...interruptedAgentOutput(reason),
        ...(late.tokenUsage ? { tokenUsage: late.tokenUsage } : {}),
        ...(late.toolHistory?.length ? { toolHistory: late.toolHistory } : {}),
        ...(late.toolHistoryForReplay?.length
          ? { toolHistoryForReplay: late.toolHistoryForReplay }
          : {}),
        ...(late.spilledToolCallIds?.length
          ? { spilledToolCallIds: late.spilledToolCallIds }
          : {}),
      };
    }
    const remainingMs = deadline - Date.now();
    // An agent that already exited will not write anything more.
    if (remainingMs <= 0 || terminalError?.())
      return interruptedAgentOutput(reason);
    await wakeup.wait(Math.min(IPC_RECONCILE_INTERVAL_MS, remainingMs));
  }
}

export function readHealthOutput(
  sessionId: string,
  timeoutMs: number | null | undefined,
  opts?: {
    terminalError?: () => string | null;
  },
): Promise<ContainerOutput> {
  return readOutputFile(sessionId, ['health-output.json'], timeoutMs, opts);
}

/**
 * Clean up a session's request IPC files, including replies that stopped
 * agents wrote after their request ended and steering inboxes left behind.
 */
export function cleanupIpc(sessionId: string): void {
  const dir = ipcDir(sessionId);
  if (!fs.existsSync(dir)) return;
  for (const file of fs.readdirSync(dir)) {
    if (
      file === 'input.json' ||
      file === 'history.json' ||
      isIpcOutputFileName(file) ||
      isSteerInboxEntryName(file)
    ) {
      fs.rmSync(path.join(dir, file), { force: true, recursive: true });
    }
  }
}

/** Removes the session dir of a warm worker that exited without a request. */
export function removeUnclaimedWarmSessionDir(sessionId: string): void {
  try {
    fs.rmSync(sessionDir(sessionId), { recursive: true, force: true });
  } catch (err) {
    logger.debug({ sessionId, err }, 'Failed to remove warm session dir');
  }
}

export function cleanupHealthIpc(sessionId: string): void {
  const dir = ipcDir(sessionId);
  for (const file of ['health-input.json', 'health-output.json']) {
    const filePath = path.join(dir, file);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }
}

/**
 * Get host paths for container mounting.
 */
export function getSessionPaths(
  sessionId: string,
  agentId: string,
): {
  ipcPath: string;
  workspacePath: string;
} {
  return {
    ipcPath: path.resolve(ipcDir(sessionId)),
    workspacePath: path.resolve(agentWorkspaceDir(agentId)),
  };
}
