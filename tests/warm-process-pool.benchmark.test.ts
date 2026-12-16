import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AGENT_LIFECYCLE } from '@hybridclaw/contracts/agent-io';
import { afterEach, expect, test, vi } from 'vitest';

const ORIGINAL_HOME = process.env.HOME;

function makeTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hc-warm-pool-bench-'));
}

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

function makeFakeChildProcess(
  pid: number,
  runtimeStartupDelayMs: number,
  requestStartDelayMs: number,
  advanceClock: (durationMs: number) => void,
  currentTime: () => number,
  recordColdStartSample: (durationMs: number) => void,
  notifyRequestStart: () => void,
) {
  const proc = new EventEmitter() as EventEmitter & {
    pid: number;
    stderr: EventEmitter;
    stdin: EventEmitter & { write: ReturnType<typeof vi.fn> };
    kill: ReturnType<typeof vi.fn>;
    killed: boolean;
    exitCode: number | null;
  };
  proc.pid = pid;
  proc.stderr = new EventEmitter();
  let inputWritten = false;
  let inputWrittenAt = 0;
  let readyForInput = false;
  let requestStarted = false;
  const maybeStartRequest = () => {
    if (!inputWritten || !readyForInput || requestStarted) return;
    requestStarted = true;
    queueMicrotask(() => {
      advanceClock(requestStartDelayMs);
      recordColdStartSample(currentTime() - inputWrittenAt);
      proc.stderr.emit(
        'data',
        Buffer.from(`${AGENT_LIFECYCLE.requestStart}\n`),
      );
      notifyRequestStart();
    });
  };
  proc.stdin = Object.assign(new EventEmitter(), {
    write: vi.fn(() => {
      inputWritten = true;
      inputWrittenAt = currentTime();
      maybeStartRequest();
      return true;
    }),
  });
  proc.killed = false;
  proc.exitCode = null;
  proc.kill = vi.fn(() => {
    proc.killed = true;
    return true;
  });
  queueMicrotask(() => {
    advanceClock(runtimeStartupDelayMs);
    readyForInput = true;
    proc.stderr.emit(
      'data',
      Buffer.from(`${AGENT_LIFECYCLE.ready}\n`),
    );
    maybeStartRequest();
  });
  return proc;
}

async function runSyntheticHostWorkload(requestStartDelayMs: number): Promise<{
  coldStartP95Ms: number | null;
  coldStartSamples: number[];
  withinBudget: boolean;
  warmClaims: number;
}> {
  process.env.HOME = makeTempHome();
  vi.resetModules();

  let now = 1_700_000_000_000;
  const coldStartSamples: number[] = [];
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const pendingRequestStarts: Array<() => void> = [];
  const waitForRequestStart = () =>
    new Promise<void>((resolve) => {
      pendingRequestStarts.push(resolve);
    });
  const notifyRequestStart = () => {
    pendingRequestStarts.shift()?.();
  };

  let nextPid = 10_000;
  const spawn = vi.fn(() => {
    nextPid += 1;
    return makeFakeChildProcess(
      nextPid,
      350,
      requestStartDelayMs,
      (durationMs) => {
        now += durationMs;
      },
      () => now,
      (durationMs) => {
        coldStartSamples.push(durationMs);
      },
      notifyRequestStart,
    ) as never;
  });
  const loggerInfo = vi.fn();
  const readOutput = vi.fn(async () => {
    await waitForRequestStart();
    return {
      status: 'success' as const,
      result: 'ok',
      toolsUsed: [],
      artifacts: [],
    };
  });
  const resolveModelRuntimeCredentials = vi.fn(async () => ({
    provider: 'hybridai' as const,
    apiKey: '',
    baseUrl: 'https://hybridai.one',
    chatbotId: 'bot-a',
    enableRag: false,
    requestHeaders: {},
    agentId: 'default',
    isLocal: false,
    contextWindow: 128_000,
    thinkingFormat: undefined,
  }));

  vi.doMock('node:child_process', async () => {
    const actual =
      await vi.importActual<typeof import('node:child_process')>(
        'node:child_process',
      );
    return {
      ...actual,
      spawn,
    };
  });
  vi.doMock('../src/infra/host-runtime-setup.js', () => ({
    ensureHostRuntimeReady: () => ({
      command: process.execPath,
      args: ['/tmp/container/dist/index.js'],
    }),
  }));
  vi.doMock('../src/infra/ipc.js', async () => {
    const actual = await vi.importActual<typeof import('../src/infra/ipc.js')>(
      '../src/infra/ipc.js',
    );
    return {
      ...actual,
      readOutput,
    };
  });
  vi.doMock('../src/providers/factory.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/providers/factory.js')
    >('../src/providers/factory.js');
    return {
      ...actual,
      resolveModelRuntimeCredentials,
    };
  });
  vi.doMock('../src/logger.js', () => ({
    logger: {
      debug: vi.fn(),
      info: loggerInfo,
      warn: vi.fn(),
      error: vi.fn(),
    },
  }));

  const { WarmProcessPool } = await import('../src/infra/warm-process-pool.js');
  const recordRequest = vi.spyOn(WarmProcessPool.prototype, 'recordRequest');
  const { hostRunner } = await import('../src/infra/host-runner.js');
  const executor = hostRunner;

  for (let index = 0; index < 20; index += 1) {
    const sessionId = `bench-${index}`;
    await executor.exec({
      sessionId,
      messages: [{ role: 'user', content: 'synthetic warm-pool turn' }],
      chatbotId: 'bot-a',
      enableRag: false,
      model: 'gpt-5',
      agentId: 'default',
      channelId: 'benchmark',
    });
    executor.stopSession(sessionId);
    await Promise.resolve();
  }

  const warmPool = recordRequest.mock.contexts[0] as InstanceType<
    typeof WarmProcessPool
  >;
  return {
    coldStartP95Ms: warmPool.coldStartP95Ms(),
    coldStartSamples,
    withinBudget: warmPool.isWithinColdStartBudget(),
    warmClaims: loggerInfo.mock.calls.filter(
      (call) => call[1] === 'Claimed warm host agent process',
    ).length,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('node:child_process');
  vi.doUnmock('../src/infra/host-runtime-setup.js');
  vi.doUnmock('../src/infra/ipc.js');
  vi.doUnmock('../src/providers/factory.js');
  vi.doUnmock('../src/logger.js');
  vi.resetModules();
  restoreEnvVar('HOME', ORIGINAL_HOME);
});

test('benchmark keeps p95 cold-start within the warm-process budget on a synthetic host workload', async () => {
  const result = await runSyntheticHostWorkload(50);

  expect(result.coldStartP95Ms).toBe(50);
  expect(result.coldStartSamples).toHaveLength(20);
  expect(result.coldStartSamples[0]).toBe(350 + 50);
  expect(result.coldStartSamples.slice(1)).toEqual(Array(19).fill(50));
  expect(result.warmClaims).toBeGreaterThan(0);
  expect(result.withinBudget).toBe(true);
});

test('benchmark detects p95 cold-start budget violations on a synthetic host workload', async () => {
  const result = await runSyntheticHostWorkload(250);

  expect(result.coldStartP95Ms).toBe(250);
  expect(result.coldStartSamples).toHaveLength(20);
  expect(result.coldStartSamples[0]).toBe(350 + 250);
  expect(result.coldStartSamples.slice(1)).toEqual(Array(19).fill(250));
  expect(result.warmClaims).toBeGreaterThan(0);
  expect(result.withinBudget).toBe(false);
});
