/**
 * Shared worker health, claiming and eviction obey each worker's lifecycle lease.
 * `worker-runner.ts` owns the pools these helpers act on, and its sandbox
 * strategy starts and stops the processes; these helpers never persist
 * session state or choose tool permissions.
 */
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { errorMessage } from '@hybridclaw/shared/errors';
import { encodeWarmWorkerFrame } from '@hybridclaw/shared/warm-worker-frame';
import type { ExecutorSessionHealthSnapshot } from '../agent/executor-types.js';
import type { RuntimeConfig } from '../config/runtime-config.js';
import { logger } from '../logger.js';
import type { ContainerInput, ContainerOutput } from '../types/container.js';
import type { McpServerConfig } from '../types/models.js';
import { containerBootstrapScriptPath } from './install-root.js';
import {
  cleanupHealthIpc,
  ensureSessionDirs,
  readHealthOutput,
  writeHealthInput,
} from './ipc.js';
import {
  normalizeWarmProcessPoolConfig,
  type WarmProcessPool,
  type WarmProcessPoolEntry,
} from './warm-process-pool.js';
import type { WorkerLifecycle } from './worker-lifecycle.js';

export const AGENT_OUTPUT_TIMEOUT_PREFIX =
  'Timeout waiting for agent output after ';
export const AGENT_READY_FOR_INPUT_LINE = '[hybridclaw-agent] ready for input';
export const AGENT_REQUEST_START_LINE =
  '[hybridclaw-agent] agent request start';
// Printed by `shutdownAgentProcess` (container/src/index.ts) before teardown.
export const AGENT_SHUTTING_DOWN_PREFIX = '[hybridclaw-agent] shutting down';
export const IDLE_TIMEOUT_MS = 300_000;
export const STDERR_HISTORY_LIMIT = 20;
export const MEMORY_SAMPLE_TTL_MS = 5_000;
// Guards the race window between a session passing its capacity check and
// setting `activity` for the run it is about to start.
export const IDLE_SESSION_EVICTION_MIN_AGE_MS = 10_000;

export interface WarmRunnerEntry extends WarmProcessPoolEntry {
  readonly sessionId: string;
  lifecycle: WorkerLifecycle;
  pendingColdStartProbeStartedAt: number | null;
  stderrHistory: string[];
}

export type WarmRunnerMode = 'container' | 'host';

export interface WarmRunnerHealthEntry extends WarmRunnerEntry {
  process: Pick<ChildProcess, 'exitCode' | 'killed'>;
  ipcSessionId: string;
  agentId: string;
  startedAt: number;
  lastUsedAt: number;
  healthProbe?: Promise<ExecutorSessionHealthSnapshot>;
}

export interface WarmPoolEligibilityParams {
  workspacePathOverride?: string;
  workspaceDisplayRootOverride?: string;
  bashProxy?: unknown;
  /** Spares hold the unscoped runtime token, so a scoped run never uses one. */
  runtimeScope?: unknown;
}

export interface MemorySample {
  at: number;
  key: string;
  totalBytes: number;
}

export function normalizeWarmProcessPoolRuntimeConfig(
  config: RuntimeConfig['container']['warmPool'],
): ReturnType<typeof normalizeWarmProcessPoolConfig> {
  return normalizeWarmProcessPoolConfig(config);
}

export function rememberStderrLine(entry: WarmRunnerEntry, line: string): void {
  entry.stderrHistory.push(line);
  if (entry.stderrHistory.length > STDERR_HISTORY_LIMIT) {
    entry.stderrHistory.splice(
      0,
      entry.stderrHistory.length - STDERR_HISTORY_LIMIT,
    );
  }
}

export function summarizeExit(
  code: number | null,
  signal: NodeJS.Signals | null,
): string {
  if (typeof code === 'number') return `exit code ${code}`;
  if (signal) return `signal ${signal}`;
  return 'unknown exit status';
}

function isInternalProgressLine(line: string): boolean {
  return (
    line === '[stream-activity]' ||
    line.startsWith('[stream] ') ||
    line.startsWith('[thinking] ') ||
    line.startsWith('[approval] ')
  );
}

export function formatWarmRunnerTerminalError(
  entry: Pick<WarmRunnerHealthEntry, 'process' | 'stderrHistory'>,
  runtimeLabel: string,
  params?: {
    code?: number | null;
    signal?: NodeJS.Signals | null;
    // Overrides the host-install repair hint for runtimes (e.g. the Docker
    // sandbox) where the host-side bootstrap script cannot fix anything.
    repairHint?: string;
  },
): string {
  const stderrText = entry.stderrHistory.join('\n');
  const missingPackageMatch = stderrText.match(
    /Cannot find package '([^']+)' imported from /,
  );
  const status = summarizeExit(
    params?.code ?? entry.process.exitCode,
    params?.signal ?? null,
  );

  if (missingPackageMatch) {
    return [
      `${runtimeLabel} exited before producing output (${status}).`,
      `Missing runtime dependency: ${missingPackageMatch[1]}.`,
      params?.repairHint ??
        `Run \`node ${containerBootstrapScriptPath()}\` to repair the install, or \`npm run setup\` from a source checkout.`,
    ].join('\n');
  }

  const detail = entry.stderrHistory
    .filter((line) => !isInternalProgressLine(line))
    .slice(-4)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return detail
    ? `${runtimeLabel} exited before producing output (${status}). ${detail}`
    : `${runtimeLabel} exited before producing output (${status}). Check the gateway log for stderr details.`;
}

function buildRunnerHealthSnapshot(
  mode: WarmRunnerMode,
  entry: WarmRunnerHealthEntry,
  params?: {
    responsive?: boolean;
    healthError?: string | null;
  },
): ExecutorSessionHealthSnapshot {
  const processAlive = !entry.process.killed && entry.process.exitCode === null;
  return {
    mode,
    sessionId: entry.sessionId,
    agentId: entry.agentId,
    responsive:
      params?.responsive ??
      (processAlive &&
        !entry.lifecycle.terminalError &&
        Boolean(entry.lifecycle.activity)),
    startedAt: entry.startedAt,
    lastUsedAt: entry.lastUsedAt,
    readyForInputAt: entry.lifecycle.readyForInputAt,
    busy: Boolean(entry.lifecycle.activity),
    terminalError: entry.lifecycle.terminalError,
    healthError: params?.healthError ?? null,
  };
}

async function pingIdleRunnerEntry(
  mode: WarmRunnerMode,
  entry: WarmRunnerHealthEntry,
): Promise<ExecutorSessionHealthSnapshot> {
  const nonce = randomUUID();
  const input: ContainerInput = {
    healthCheck: { nonce },
    sessionId: entry.sessionId,
    messages: [],
    chatbotId: '',
    enableRag: false,
    apiKey: '',
    baseUrl: '',
    model: '',
    channelId: '',
  };

  try {
    cleanupHealthIpc(entry.ipcSessionId);
    ensureSessionDirs(entry.ipcSessionId);
    writeHealthInput(entry.ipcSessionId, input);
    const output = await readHealthOutput(entry.ipcSessionId, 1_000, {
      terminalError: () => entry.lifecycle.terminalError,
    });
    const expected = `HEALTH_OK:${nonce}`;
    const responsive =
      output.status === 'success' && output.result === expected;
    return buildRunnerHealthSnapshot(mode, entry, {
      responsive,
      healthError: responsive
        ? null
        : output.error ||
          `unexpected health response: ${output.result || output.status}`,
    });
  } catch (error) {
    return buildRunnerHealthSnapshot(mode, entry, {
      responsive: false,
      healthError: errorMessage(error),
    });
  }
}

export async function pingWarmRunnerHealthEntry(
  mode: WarmRunnerMode,
  entry: WarmRunnerHealthEntry,
): Promise<ExecutorSessionHealthSnapshot> {
  if (entry.healthProbe) return entry.healthProbe;
  if (entry.lifecycle.activity) return buildRunnerHealthSnapshot(mode, entry);
  if (
    entry.process.killed ||
    entry.process.exitCode !== null ||
    entry.lifecycle.terminalError
  ) {
    return buildRunnerHealthSnapshot(mode, entry, { responsive: false });
  }

  const probe = pingIdleRunnerEntry(mode, entry);
  entry.healthProbe = probe;
  try {
    return await probe;
  } finally {
    if (entry.healthProbe === probe) {
      entry.healthProbe = undefined;
    }
  }
}

export function observeAgentLifecycleLine<T extends WarmRunnerEntry>(
  entry: T,
  line: string,
  warmPool: WarmProcessPool<T>,
): boolean {
  if (line === AGENT_READY_FOR_INPUT_LINE) {
    entry.lifecycle.ready(Date.now());
    return true;
  }
  if (line === AGENT_REQUEST_START_LINE) {
    const startedAt = entry.pendingColdStartProbeStartedAt;
    if (startedAt != null) {
      warmPool.recordColdStart(Date.now() - startedAt);
      entry.pendingColdStartProbeStartedAt = null;
    }
    entry.lifecycle.activity?.notify();
    return true;
  }
  // Kept in the stderr history: it explains the exit that follows.
  if (line.startsWith(AGENT_SHUTTING_DOWN_PREFIX)) entry.lifecycle.retire();
  return false;
}

// 10s (agent call, 2026-11-09): the grace `docker stop` gives containers
// before SIGKILL; the agent's teardown (bash, browser, MCP) fits in it.
const HOST_STOP_GRACE_MS = 10_000;

/** SIGTERM now; SIGKILL if the process is still running after the grace. */
export function terminateProcess(
  proc: Pick<ChildProcess, 'kill' | 'exitCode' | 'signalCode' | 'once'>,
  sessionId: string,
): void {
  const kill = (signal: NodeJS.Signals) => {
    try {
      proc.kill(signal);
      return true;
    } catch (err) {
      logger.debug({ sessionId, err, signal }, 'Failed to signal host agent');
      return false;
    }
  };
  if (!kill('SIGTERM')) return;
  const escalate = setTimeout(() => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    logger.warn({ sessionId }, 'Host agent ignored SIGTERM; sending SIGKILL');
    kill('SIGKILL');
  }, HOST_STOP_GRACE_MS);
  escalate.unref();
  proc.once('exit', () => clearTimeout(escalate));
}

/** A pooled worker that can take the session's next request over IPC. */
export function isReusableWorker(entry: {
  lifecycle: WorkerLifecycle;
  process: Pick<ChildProcess, 'exitCode' | 'killed'>;
}): boolean {
  return (
    entry.lifecycle.reusable &&
    !entry.process.killed &&
    entry.process.exitCode === null
  );
}

/** Set by an attempt whose worker exited with the turn's input unread. */
export interface WorkerAttempt {
  inputRefused: boolean;
}

/**
 * A worker can start its own idle shutdown just as the gateway hands it a
 * turn. Such a turn never ran, so it goes once to a fresh worker; a second
 * refusal is returned as the error it is.
 */
export async function retryRefusedInputOnce(
  sessionId: string,
  run: (attempt: WorkerAttempt) => Promise<ContainerOutput>,
): Promise<ContainerOutput> {
  const attempt: WorkerAttempt = { inputRefused: false };
  const output = await run(attempt);
  if (!attempt.inputRefused) return output;
  logger.info(
    { sessionId },
    'Worker exited without reading the turn; retrying on a fresh worker',
  );
  return run({ inputRefused: false });
}

export function refusedInputOutput(output: ContainerOutput): ContainerOutput {
  return {
    status: 'error',
    result: null,
    toolsUsed: [],
    error: `${output.error || 'Worker stopped.'}\nThe worker exited before reading this turn, so the turn did not run.`,
  };
}

export function canUseWarmPool(
  warmPool: Pick<WarmProcessPool<WarmRunnerEntry>, 'enabled'>,
  params: WarmPoolEligibilityParams,
): boolean {
  return (
    warmPool.enabled &&
    !params.workspacePathOverride?.trim() &&
    !params.workspaceDisplayRootOverride?.trim() &&
    !params.bashProxy &&
    !params.runtimeScope
  );
}

export function createWarmSessionId(agentId: string): string {
  const safeAgent = agentId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `warm_${safeAgent}_${Date.now()}_${randomBytes(6).toString('hex')}`;
}

export function isTimedOutAgentOutput(output: ContainerOutput): boolean {
  return (
    output.status === 'error' &&
    typeof output.error === 'string' &&
    output.error.startsWith(AGENT_OUTPUT_TIMEOUT_PREFIX)
  );
}

/**
 * Background runs (scheduled tasks, heartbeats, goal loops) stop one process
 * short of the limit. A user's turn then always finds a free process unless
 * other user turns hold them all.
 */
export function processLimitForRun(
  maxProcessCount: number,
  background: boolean | undefined,
): number {
  return background && maxProcessCount > 1
    ? maxProcessCount - 1
    : maxProcessCount;
}

export function getTotalWarmProcessCount<T extends WarmRunnerEntry>(
  pool: Map<string, T>,
  warmPool: WarmProcessPool<T>,
): number {
  return pool.size + warmPool.size;
}

export function removeWarmPoolEntry<T extends WarmRunnerEntry>(
  pool: Map<string, T>,
  warmPool: WarmProcessPool<T>,
  entry: T,
): void {
  warmPool.delete(entry.id);
  for (const [sessionId, active] of pool) {
    if (active === entry) pool.delete(sessionId);
  }
}

export function enforceWarmPoolPressure<T extends WarmRunnerEntry>(params: {
  pool: Map<string, T>;
  warmPool: WarmProcessPool<T>;
  maxProcessCount: number;
  getObservedMemoryBytes: () => number;
  stopEntries: (entries: T[]) => void;
}): void {
  if (params.warmPool.size === 0) return;
  const totalProcessCount = getTotalWarmProcessCount(
    params.pool,
    params.warmPool,
  );
  const overCapacity = totalProcessCount > params.maxProcessCount;
  if (!overCapacity && !params.warmPool.memoryPressureEnabled) return;
  params.stopEntries(
    params.warmPool.evictForPressure({
      totalProcessCount,
      maxProcessCount: params.maxProcessCount,
      rssBytes: overCapacity ? undefined : params.getObservedMemoryBytes(),
    }),
  );
}

export function getCachedObservedMemoryBytes<
  T extends WarmRunnerEntry,
>(params: {
  cache: MemorySample | null;
  setCache: (sample: MemorySample) => void;
  isRefreshInFlight: () => boolean;
  setRefreshInFlight: (value: boolean) => void;
  activeEntries: T[];
  warmEntries: T[];
  memoryPressureEnabled: boolean;
  keyForEntry: (entry: T) => string | null;
  refreshTotalBytes: (keys: string[]) => Promise<number>;
}): number {
  if (params.warmEntries.length === 0 || !params.memoryPressureEnabled)
    return 0;
  const keys = [...params.activeEntries, ...params.warmEntries]
    .map((entry) => params.keyForEntry(entry))
    .filter((key): key is string => Boolean(key));
  const sampleKey = Array.from(new Set(keys)).sort().join('\n');
  const now = Date.now();
  const currentCache = params.cache?.key === sampleKey ? params.cache : null;
  if (currentCache && now - currentCache.at < MEMORY_SAMPLE_TTL_MS) {
    return currentCache.totalBytes;
  }

  if (!params.isRefreshInFlight()) {
    params.setRefreshInFlight(true);
    params
      .refreshTotalBytes(keys)
      .then((totalBytes) => {
        params.setCache({ at: Date.now(), key: sampleKey, totalBytes });
      })
      .catch(() => {
        // Sampling is best-effort; over-capacity eviction does not depend on it.
      })
      .finally(() => {
        params.setRefreshInFlight(false);
      });
  }
  return currentCache?.totalBytes ?? params.cache?.totalBytes ?? 0;
}

export function claimWarmEntry<T extends WarmRunnerEntry>(params: {
  pool: Map<string, T>;
  warmPool: WarmProcessPool<T>;
  sessionId: string;
  agentId: string;
  eligibility: WarmPoolEligibilityParams;
  /** False for a spare whose spawn-time state has changed since. */
  isCurrent: (entry: T) => boolean;
  discard: (entry: T) => void;
  logClaim: (entry: T) => void;
}): T | null {
  if (!canUseWarmPool(params.warmPool, params.eligibility)) return null;
  let entry = params.warmPool.claim(params.agentId);
  while (entry && !params.isCurrent(entry)) {
    params.discard(entry);
    entry = params.warmPool.claim(params.agentId);
  }
  if (!entry) return null;
  if (!entry.lifecycle.reusable) return null;
  entry.lifecycle.claim(params.sessionId);
  entry.lastUsedAt = Date.now();
  params.pool.set(params.sessionId, entry);
  params.logClaim(entry);
  return entry;
}

export function collectIdleSessionEvictions<
  T extends WarmRunnerHealthEntry,
>(params: {
  pool: Map<string, T>;
  warmPool: WarmProcessPool<T>;
  maxProcessCount: number;
}): T[] {
  const excess =
    params.pool.size + params.warmPool.size + 1 - params.maxProcessCount;
  if (excess <= 0) return [];

  const now = Date.now();
  const candidates = Array.from(params.pool.values()).filter(
    (entry) =>
      isReusableWorker(entry) &&
      now - entry.lastUsedAt >= IDLE_SESSION_EVICTION_MIN_AGE_MS,
  );
  candidates.sort((left, right) => left.lastUsedAt - right.lastUsedAt);
  return candidates.slice(0, excess);
}

/**
 * Hands a new warm worker its MCP servers on stdin, so it connects them while
 * it waits for a request. Skipped once the worker is claimed: its first
 * request then carries the servers itself.
 */
export async function sendWarmWorkerFrame(
  entry: WarmRunnerEntry & {
    process: Pick<ChildProcess, 'stdin' | 'killed' | 'exitCode'>;
  },
  resolveMcpServers: () => Promise<Record<string, McpServerConfig>>,
): Promise<void> {
  try {
    const mcpServers = await resolveMcpServers();
    if (
      !entry.lifecycle.isSpare ||
      entry.process.killed ||
      entry.process.exitCode !== null
    )
      return;
    if (Object.keys(mcpServers).length === 0) return;
    entry.process.stdin?.write(encodeWarmWorkerFrame(mcpServers));
  } catch (err) {
    logger.warn(
      { agentId: entry.agentId, err },
      'Failed to send MCP servers to warm worker',
    );
  }
}

export function maintainWarmPool<T extends WarmRunnerEntry>(params: {
  pool: Map<string, T>;
  warmPool: WarmProcessPool<T>;
  maxProcessCount: number;
  agentId: string;
  eligibility: WarmPoolEligibilityParams;
  /** `warmPool.generation` when the run began: a stop-all since then wins. */
  generation: number;
  stopEntries: (entries: T[]) => void;
  spawnWarm: (sessionId: string, agentId: string) => void;
}): void {
  if (params.generation !== params.warmPool.generation) return;
  if (!canUseWarmPool(params.warmPool, params.eligibility)) return;
  const targetSize = params.warmPool.targetIdleForAgent(params.agentId);
  params.stopEntries(params.warmPool.trimAgent(params.agentId, targetSize));
  while (
    params.warmPool.idleCountForAgent(params.agentId) < targetSize &&
    getTotalWarmProcessCount(params.pool, params.warmPool) <
      params.maxProcessCount
  ) {
    params.spawnWarm(createWarmSessionId(params.agentId), params.agentId);
  }
}
