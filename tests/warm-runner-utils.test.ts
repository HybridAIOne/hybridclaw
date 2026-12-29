import { AGENT_LIFECYCLE } from '@hybridclaw/contracts/agent-io';
import { expect, test, vi } from 'vitest';
import { WarmProcessPool } from '../src/infra/warm-process-pool.js';
import {
  claimWarmEntry,
  collectIdleSessionEvictions,
  createWarmSessionId,
  enforceWarmPoolPressure,
  formatWarmRunnerTerminalError,
  getCachedObservedMemoryBytes,
  IDLE_SESSION_EVICTION_MIN_AGE_MS,
  type MemorySample,
  maintainWarmPool,
  observeAgentLifecycleLine,
  retryRefusedInputOnce,
  type WarmRunnerEntry,
  type WarmRunnerHealthEntry,
} from '../src/infra/warm-runner-utils.js';
import { WorkerLifecycle } from '../src/infra/worker-lifecycle.js';

function makeWarmPool(config: {
  enabled?: boolean;
  minIdlePerActiveAgent?: number;
  maxIdlePerAgent?: number;
  memoryPressureRssBytes?: number;
}): WarmProcessPool<WarmRunnerEntry> {
  return new WarmProcessPool<WarmRunnerEntry>({
    enabled: config.enabled ?? true,
    coldStartBudgetMs: 200,
    trafficWindowMs: 3_600_000,
    minIdlePerActiveAgent: config.minIdlePerActiveAgent ?? 1,
    maxIdlePerAgent: config.maxIdlePerAgent ?? 2,
    memoryPressureRssBytes: config.memoryPressureRssBytes ?? 0,
  });
}

function makeEntry(
  id: string,
  agentId = 'agent_a',
  lastUsedAt = 100,
): WarmRunnerEntry {
  const lifecycle = new WorkerLifecycle(null);
  return {
    id,
    get sessionId() {
      return lifecycle.owner.kind === 'session'
        ? lifecycle.owner.sessionId
        : id;
    },
    agentId,
    lastUsedAt,
    lifecycle,
    pendingColdStartProbeStartedAt: null,
    stderrHistory: [],
    stop: vi.fn(),
  };
}

function makeHealthEntry(params: {
  id: string;
  lastUsedAt: number;
  activity?: WorkerLifecycle['activity'];
  killed?: boolean;
  exitCode?: number | null;
}): WarmRunnerHealthEntry {
  const entry = makeEntry(params.id, 'agent_a', params.lastUsedAt);
  entry.lifecycle.claim(params.id);
  if (params.activity) entry.lifecycle.begin('request', params.activity);
  return {
    ...entry,
    ipcSessionId: params.id,
    startedAt: 0,
    process: {
      killed: params.killed ?? false,
      exitCode: params.exitCode ?? null,
    },
  };
}

test('creates warm session IDs with sanitized agents and crypto entropy', () => {
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);

  const first = createWarmSessionId('agent/a:b');
  const second = createWarmSessionId('agent/a:b');
  nowSpy.mockRestore();

  expect(first).toMatch(/^warm_agent_a_b_1700000000000_[0-9a-f]{12}$/);
  expect(second).toMatch(/^warm_agent_a_b_1700000000000_[0-9a-f]{12}$/);
  expect(first).not.toBe(second);
});

test('claims an existing warming entry instead of forcing another spawn', () => {
  const active = new Map<string, WarmRunnerEntry>();
  const warmPool = makeWarmPool({});
  const warming = makeEntry('warm-1');
  warming.isReady = () => false;
  const logClaim = vi.fn();
  warmPool.add(warming);

  const claimed = claimWarmEntry({
    pool: active,
    warmPool,
    sessionId: 'request-1',
    agentId: 'agent_a',
    eligibility: {},
    isCurrent: () => true,
    discard: vi.fn(),
    logClaim,
  });

  expect(claimed).toBe(warming);
  expect(warming.sessionId).toBe('request-1');
  expect(warming.lifecycle.isSpare).toBe(false);
  expect(active.get('request-1')).toBe(warming);
  expect(warmPool.size).toBe(0);
  expect(logClaim).toHaveBeenCalledWith(warming);
});

test.each([
  { workspacePathOverride: '/custom/workspace' },
  { workspaceDisplayRootOverride: '/display' },
  { bashProxy: { mode: 'docker-exec' } },
  { runtimeScope: { agentId: 'agent_a', scopeId: 'scope-1' } },
])(
  'skips warm claim when request eligibility is not pool-safe: %o',
  (eligibility) => {
    const active = new Map<string, WarmRunnerEntry>();
    const warmPool = makeWarmPool({});
    const warm = makeEntry('warm-1');
    warmPool.add(warm);

    const claimed = claimWarmEntry({
      pool: active,
      warmPool,
      sessionId: 'request-1',
      agentId: 'agent_a',
      eligibility,
      isCurrent: () => true,
      discard: vi.fn(),
      logClaim: vi.fn(),
    });

    expect(claimed).toBeNull();
    expect(active.size).toBe(0);
    expect(warmPool.size).toBe(1);
  },
);

test('discards outdated spares until one is current', () => {
  const active = new Map<string, WarmRunnerEntry>();
  const warmPool = makeWarmPool({});
  const stale = makeEntry('warm-stale');
  const current = makeEntry('warm-current');
  stale.lastUsedAt = 2;
  current.lastUsedAt = 1;
  warmPool.add(stale);
  warmPool.add(current);
  const discard = vi.fn();

  const claimed = claimWarmEntry({
    pool: active,
    warmPool,
    sessionId: 'request-1',
    agentId: 'agent_a',
    eligibility: {},
    isCurrent: (entry) => entry === current,
    discard,
    logClaim: vi.fn(),
  });

  expect(claimed).toBe(current);
  expect(discard.mock.calls).toEqual([[stale]]);
  expect(warmPool.size).toBe(0);
});

test('claims nothing when every spare is outdated', () => {
  const active = new Map<string, WarmRunnerEntry>();
  const warmPool = makeWarmPool({});
  const stale = makeEntry('warm-stale');
  warmPool.add(stale);
  const discard = vi.fn();

  const claimed = claimWarmEntry({
    pool: active,
    warmPool,
    sessionId: 'request-1',
    agentId: 'agent_a',
    eligibility: {},
    isCurrent: () => false,
    discard,
    logClaim: vi.fn(),
  });

  expect(claimed).toBeNull();
  expect(discard).toHaveBeenCalledWith(stale);
  expect(active.size).toBe(0);
  expect(warmPool.size).toBe(0);
});

test('observes readiness and records cold-start from agent request start', () => {
  const nowSpy = vi.spyOn(Date, 'now');
  const warmPool = makeWarmPool({});
  const entry = makeEntry('warm-1');
  const notify = vi.fn();
  entry.lifecycle.claim('session');
  entry.lifecycle.begin('request', { lastActivityMs: 0, notify });
  entry.pendingColdStartProbeStartedAt = 1_000;

  nowSpy.mockReturnValue(1_050);
  const observe = (line: string) =>
    observeAgentLifecycleLine(entry, line, warmPool);
  expect(observe(`${AGENT_LIFECYCLE.ready} extra`)).toBe(false);
  expect(entry.lifecycle.readyForInputAt).toBeNull();
  expect(observe(AGENT_LIFECYCLE.ready)).toBe(true);
  expect(entry.lifecycle.readyForInputAt).toBe(1_050);

  nowSpy.mockReturnValue(1_125);
  expect(observe(`${AGENT_LIFECYCLE.requestStart} extra`)).toBe(false);
  expect(observe(AGENT_LIFECYCLE.requestStart)).toBe(true);
  expect(entry.pendingColdStartProbeStartedAt).toBeNull();
  expect(warmPool.coldStartP95Ms()).toBe(125);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(observe('ordinary stderr')).toBe(false);
  expect(observe(`${AGENT_LIFECYCLE.shutdownPrefix} (SIGTERM)`)).toBe(false);
  expect(entry.lifecycle.phase).toBe('retiring');
  expect(entry.lifecycle.terminalError).toBeNull();

  nowSpy.mockRestore();
});

test('a second refusal ends the turn without a third attempt', async () => {
  let calls = 0;
  const result = await retryRefusedInputOnce('session', async (attempt) => {
    if (++calls > 2) throw new Error('unexpected replay');
    expect(attempt.inputRefused).toBe(false);
    attempt.inputRefused = true;
    return {
      status: 'error',
      result: null,
      error: String(calls),
      toolsUsed: [],
    };
  });
  expect(result.error).toBe('2');
});

test('enforces memory pressure by stopping selected warm entries', () => {
  const active = new Map<string, WarmRunnerEntry>();
  const warmPool = makeWarmPool({ memoryPressureRssBytes: 1_000 });
  const old = makeEntry('old', 'agent_a', 100);
  const fresh = makeEntry('fresh', 'agent_a', 200);
  warmPool.add(old);
  warmPool.add(fresh);
  const stopEntries = vi.fn();
  const getObservedMemoryBytes = vi.fn(() => 1_500);

  enforceWarmPoolPressure({
    pool: active,
    warmPool,
    maxProcessCount: 10,
    getObservedMemoryBytes,
    stopEntries,
  });

  expect(getObservedMemoryBytes).toHaveBeenCalledOnce();
  expect(stopEntries).toHaveBeenCalledWith([old]);
  expect(warmPool.size).toBe(1);
  expect(warmPool.claim('agent_a')).toBe(fresh);
});

test('enforces process capacity without sampling memory', () => {
  const active = new Map<string, WarmRunnerEntry>([
    ['active-1', makeEntry('active-1', 'agent_a', 300)],
  ]);
  const warmPool = makeWarmPool({ memoryPressureRssBytes: 1_000 });
  const warm = makeEntry('warm-1', 'agent_a', 100);
  warmPool.add(warm);
  const stopEntries = vi.fn();
  const getObservedMemoryBytes = vi.fn(() => 0);

  enforceWarmPoolPressure({
    pool: active,
    warmPool,
    maxProcessCount: 1,
    getObservedMemoryBytes,
    stopEntries,
  });

  expect(getObservedMemoryBytes).not.toHaveBeenCalled();
  expect(stopEntries).toHaveBeenCalledWith([warm]);
});

test('omits internal stream progress lines from terminal error details', () => {
  const error = formatWarmRunnerTerminalError(
    {
      process: { exitCode: 1, killed: false },
      stderrHistory: [
        '[thinking] IHVzZXIgd2FudHM=',
        '[stream-activity]',
        '[stream] SGVsbG8=',
        'runtime crashed',
      ],
    },
    'Host agent process',
    { code: 1, signal: null },
  );

  expect(error).toBe(
    'Host agent process exited before producing output (exit code 1). runtime crashed',
  );
  expect(error).not.toContain('[thinking]');
  expect(error).not.toContain('[stream-activity]');
  expect(error).not.toContain('[stream]');
});

test('maintains target warm entries for recent agent traffic', () => {
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const active = new Map<string, WarmRunnerEntry>();
  const warmPool = makeWarmPool({
    minIdlePerActiveAgent: 1,
    maxIdlePerAgent: 2,
  });
  warmPool.recordRequest('agent_a', 30_000, 1_700_000_000_000);
  const spawned: string[] = [];

  maintainWarmPool({
    pool: active,
    warmPool,
    maxProcessCount: 3,
    agentId: 'agent_a',
    eligibility: {},
    generation: warmPool.generation,
    stopEntries: vi.fn(),
    spawnWarm: (sessionId, agentId) => {
      spawned.push(`${agentId}:${sessionId}`);
      warmPool.add(makeEntry(sessionId, agentId));
    },
  });

  expect(spawned).toHaveLength(1);
  expect(spawned[0]).toMatch(/^agent_a:warm_agent_a_/);
  expect(warmPool.idleCountForAgent('agent_a')).toBe(1);

  nowSpy.mockRestore();
});

test('does not maintain warm entries for ineligible requests', () => {
  const active = new Map<string, WarmRunnerEntry>();
  const warmPool = makeWarmPool({});
  warmPool.recordRequest('agent_a', 30_000);
  const spawnWarm = vi.fn();

  maintainWarmPool({
    pool: active,
    warmPool,
    maxProcessCount: 3,
    agentId: 'agent_a',
    eligibility: { bashProxy: { mode: 'docker-exec' } },
    generation: warmPool.generation,
    stopEntries: vi.fn(),
    spawnWarm,
  });

  expect(spawnWarm).not.toHaveBeenCalled();
  expect(warmPool.size).toBe(0);
});

test('uses the last known memory sample while refreshing a changed pool sample', async () => {
  let cache: MemorySample | null = {
    at: 1_700_000_000_000,
    key: 'old-pid',
    totalBytes: 512,
  };
  let refreshInFlight = false;
  const entry = makeEntry('warm-1');
  entry.lifecycle.ready(1);
  const refreshTotalBytes = vi.fn(async () => 1024);

  const observed = getCachedObservedMemoryBytes({
    cache,
    setCache: (sample) => {
      cache = sample;
    },
    isRefreshInFlight: () => refreshInFlight,
    setRefreshInFlight: (value) => {
      refreshInFlight = value;
    },
    activeEntries: [],
    warmEntries: [entry],
    memoryPressureEnabled: true,
    keyForEntry: (warmEntry) => warmEntry.id,
    refreshTotalBytes,
  });

  expect(observed).toBe(512);
  expect(refreshTotalBytes).toHaveBeenCalledWith(['warm-1']);
  await new Promise((resolve) => setImmediate(resolve));
  expect(cache).toMatchObject({
    key: 'warm-1',
    totalBytes: 1024,
  });
  expect(refreshInFlight).toBe(false);
});

test('collectIdleSessionEvictions returns nothing under capacity', () => {
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const pool = new Map<string, WarmRunnerHealthEntry>([
    ['s1', makeHealthEntry({ id: 's1', lastUsedAt: 0 })],
  ]);
  const warmPool = makeWarmPool(
    {},
  ) as unknown as WarmProcessPool<WarmRunnerHealthEntry>;

  const evictions = collectIdleSessionEvictions({
    pool,
    warmPool,
    maxProcessCount: 3,
  });

  expect(evictions).toEqual([]);
  nowSpy.mockRestore();
});

test('collectIdleSessionEvictions skips busy entries', () => {
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const pool = new Map<string, WarmRunnerHealthEntry>([
    [
      's1',
      makeHealthEntry({
        id: 's1',
        lastUsedAt: 0,
        activity: { lastActivityMs: 0, notify: vi.fn() },
      }),
    ],
  ]);
  const warmPool = makeWarmPool(
    {},
  ) as unknown as WarmProcessPool<WarmRunnerHealthEntry>;

  const evictions = collectIdleSessionEvictions({
    pool,
    warmPool,
    maxProcessCount: 1,
  });

  expect(evictions).toEqual([]);
  nowSpy.mockRestore();
});

test('collectIdleSessionEvictions skips dead processes', () => {
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const pool = new Map<string, WarmRunnerHealthEntry>([
    ['s1', makeHealthEntry({ id: 's1', lastUsedAt: 0, killed: true })],
    ['s2', makeHealthEntry({ id: 's2', lastUsedAt: 0, exitCode: 1 })],
  ]);
  const warmPool = makeWarmPool(
    {},
  ) as unknown as WarmProcessPool<WarmRunnerHealthEntry>;

  const evictions = collectIdleSessionEvictions({
    pool,
    warmPool,
    maxProcessCount: 1,
  });

  expect(evictions).toEqual([]);
  nowSpy.mockRestore();
});

test('collectIdleSessionEvictions skips entries used too recently', () => {
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const pool = new Map<string, WarmRunnerHealthEntry>([
    [
      's1',
      makeHealthEntry({
        id: 's1',
        lastUsedAt: 1_000_000 - (IDLE_SESSION_EVICTION_MIN_AGE_MS - 1),
      }),
    ],
  ]);
  const warmPool = makeWarmPool(
    {},
  ) as unknown as WarmProcessPool<WarmRunnerHealthEntry>;

  const evictions = collectIdleSessionEvictions({
    pool,
    warmPool,
    maxProcessCount: 1,
  });

  expect(evictions).toEqual([]);
  nowSpy.mockRestore();
});

test('collectIdleSessionEvictions returns LRU-first up to the excess count', () => {
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const oldest = makeHealthEntry({ id: 'oldest', lastUsedAt: 100 });
  const middle = makeHealthEntry({ id: 'middle', lastUsedAt: 200 });
  const newest = makeHealthEntry({ id: 'newest', lastUsedAt: 300 });
  const pool = new Map<string, WarmRunnerHealthEntry>([
    ['newest', newest],
    ['oldest', oldest],
    ['middle', middle],
  ]);
  const warmPool = makeWarmPool(
    {},
  ) as unknown as WarmProcessPool<WarmRunnerHealthEntry>;

  // pool.size(3) + warmPool.size(0) + 1 - maxProcessCount(3) = 1 excess slot needed.
  const evictions = collectIdleSessionEvictions({
    pool,
    warmPool,
    maxProcessCount: 3,
  });

  expect(evictions).toEqual([oldest]);
  nowSpy.mockRestore();
});
