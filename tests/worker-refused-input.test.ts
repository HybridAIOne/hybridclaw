import type { SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

import { expect, test, vi } from 'vitest';

import { ipcOutputFileName } from '@hybridclaw/shared/ipc-output-files';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const makeTempDir = useTempDir('hybridclaw-refused-input-');
useCleanMocks({
  resetModules: true,
  unstubAllEnvs: true,
  unmock: [
    'node:child_process',
    '../src/infra/host-runtime-setup.js',
    '../src/logger.js',
    '../src/providers/factory.js',
  ],
});

const SHUTDOWN_LINE = '[hybridclaw-agent] shutting down (idle timeout)\n';

/**
 * A fake agent worker on the real IPC directory: it answers requests that
 * arrive on stdin and, like the agent after its idle deadline, never reads
 * `input.json` once told to shut down.
 */
function makeFakeWorker(ipcPath: string) {
  const proc = new EventEmitter() as EventEmitter & {
    ipcPath: string;
    stderr: EventEmitter;
    stdin: EventEmitter & { write: ReturnType<typeof vi.fn> };
    kill: ReturnType<typeof vi.fn>;
    killed: boolean;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    requests: string[];
  };
  proc.ipcPath = ipcPath;
  proc.stderr = new EventEmitter();
  proc.requests = [];
  proc.stdin = Object.assign(new EventEmitter(), {
    write: vi.fn((line: string) => {
      const message = JSON.parse(line) as { requestId?: string };
      if (!message.requestId) return true; // warm MCP frame
      proc.requests.push(message.requestId);
      reply(ipcPath, message.requestId);
      return true;
    }),
  });
  proc.killed = false;
  proc.exitCode = null;
  proc.signalCode = null;
  proc.kill = vi.fn(() => {
    proc.killed = true;
    return true;
  });
  return proc;
}
type FakeWorker = ReturnType<typeof makeFakeWorker>;

function reply(ipcPath: string, requestId: string): void {
  fs.writeFileSync(
    path.join(ipcPath, ipcOutputFileName(requestId)),
    JSON.stringify({ status: 'success', result: 'done', toolsUsed: [] }),
  );
}

/** The agent's idle-timeout teardown ends in a clean exit. */
function exitCleanly(worker: FakeWorker): void {
  worker.exitCode = 0;
  worker.emit('exit', 0, null);
  worker.emit('close', 0, null);
}

function workerIpcPath(args: string[] = [], options?: SpawnOptions) {
  const mount = args.find((arg) => arg.endsWith(':/ipc:rw'));
  return mount
    ? mount.slice(0, -':/ipc:rw'.length)
    : options?.env?.HYBRIDCLAW_AGENT_IPC_DIR;
}

function mockRunnerDeps(workers: FakeWorker[]) {
  const spawn = vi.fn(
    (_command: string, args?: string[], options?: SpawnOptions) => {
      const ipcPath = workerIpcPath(args, options);
      const proc = makeFakeWorker(ipcPath ?? '');
      if (ipcPath) workers.push(proc);
      return proc;
    },
  );
  vi.doMock('node:child_process', async (importOriginal) => ({
    ...(await importOriginal<typeof import('node:child_process')>()),
    spawn,
  }));
  vi.doMock('../src/providers/factory.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/providers/factory.js')>()),
    resolveModelRuntimeCredentials: async () => ({
      provider: 'hybridai',
      apiKey: '',
      baseUrl: 'https://hybridai.one',
      chatbotId: 'bot-a',
      enableRag: false,
      requestHeaders: {},
      agentId: 'main',
      isLocal: false,
      contextWindow: 128_000,
    }),
  }));
  vi.doMock('../src/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }));
}

const RUNNERS = [
  {
    runner: 'ContainerExecutor',
    createExecutor: async () => {
      const { ContainerExecutor } = await import(
        '../src/infra/container-runner.js'
      );
      return new ContainerExecutor();
    },
  },
  {
    runner: 'HostExecutor',
    createExecutor: async () => {
      vi.doMock('../src/infra/host-runtime-setup.js', () => ({
        ensureHostRuntimeReady: () => ({
          command: process.execPath,
          args: ['/tmp/container/dist/index.js'],
        }),
      }));
      const { HostExecutor } = await import('../src/infra/host-runner.js');
      return new HostExecutor();
    },
  },
];

function turn(content: string) {
  return {
    sessionId: 'session-idle',
    messages: [{ role: 'user' as const, content }],
    chatbotId: 'bot-a',
    enableRag: false,
    model: 'gpt-5',
    agentId: 'main',
    channelId: 'tui',
  };
}

async function setUp(createExecutor: () => Promise<{
  exec: (params: ReturnType<typeof turn>) => Promise<unknown>;
}>) {
  vi.stubEnv('HOME', makeTempDir());
  const workers: FakeWorker[] = [];
  mockRunnerDeps(workers);
  const executor = await createExecutor();
  await expect(executor.exec(turn('first'))).resolves.toMatchObject({
    status: 'success',
  });
  const first = workers[0];
  if (!first) throw new Error('Fixture worker was not spawned.');
  return { executor, workers, first };
}

test.each(RUNNERS)(
  '$runner sends a turn the worker left unread to a fresh worker',
  async ({ createExecutor }) => {
    const { executor, workers, first } = await setUp(createExecutor);
    const inputPath = path.join(first.ipcPath, 'input.json');

    // The gateway still sees the worker as idle and hands it the turn...
    const second = executor.exec(turn('second'));
    await vi.waitFor(() => expect(fs.existsSync(inputPath)).toBe(true));
    // ...but its idle deadline already passed: it exits without reading it.
    first.stderr.emit('data', Buffer.from(SHUTDOWN_LINE));
    exitCleanly(first);

    await expect(second).resolves.toMatchObject({
      status: 'success',
      result: 'done',
    });
    const fresh = workers.find((worker) => worker.requests.length > 0 && worker !== first);
    expect(fresh?.requests).toHaveLength(1);
    expect(first.requests).toHaveLength(1);
    expect(fs.existsSync(inputPath)).toBe(false);
  },
);

test.each(RUNNERS)(
  '$runner stops handing turns to a worker that announced its shutdown',
  async ({ createExecutor }) => {
    const { executor, workers, first } = await setUp(createExecutor);
    first.stderr.emit('data', Buffer.from(SHUTDOWN_LINE));

    await expect(executor.exec(turn('second'))).resolves.toMatchObject({
      status: 'success',
    });
    // The turn went to a new worker on stdin, never to the leaving one.
    expect(fs.existsSync(path.join(first.ipcPath, 'input.json'))).toBe(false);
    expect(first.requests).toHaveLength(1);
    expect(workers.filter((worker) => worker.requests.length > 0)).toHaveLength(
      2,
    );
  },
);

test.each(RUNNERS)(
  '$runner does not replay a turn the worker took before it exited',
  async ({ createExecutor }) => {
    const { executor, workers, first } = await setUp(createExecutor);
    const inputPath = path.join(first.ipcPath, 'input.json');

    const second = executor.exec(turn('second'));
    await vi.waitFor(() => expect(fs.existsSync(inputPath)).toBe(true));
    fs.unlinkSync(inputPath); // the agent took the request, then crashed
    exitCleanly(first);

    const output = await second;
    expect(output).toMatchObject({ status: 'error', result: null });
    expect((output as { error: string }).error).toContain(
      'Worker recovery refused',
    );
    expect(workers.filter((worker) => worker.requests.length > 0)).toHaveLength(
      1,
    );
  },
);

test('HostExecutor kills a worker that outlives the SIGTERM grace period', async () => {
  const [, host] = RUNNERS;
  const { executor, first } = await setUp(host.createExecutor);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    (executor as unknown as { stopSession(id: string): boolean }).stopSession(
      'session-idle',
    );
    expect(first.kill).toHaveBeenCalledWith('SIGTERM');
    vi.advanceTimersByTime(9_999);
    expect(first.kill).not.toHaveBeenCalledWith('SIGKILL');
    vi.advanceTimersByTime(1);
    expect(first.kill).toHaveBeenCalledWith('SIGKILL');
  } finally {
    vi.useRealTimers();
  }
});

test('HostExecutor does not kill a worker that exited on SIGTERM', async () => {
  const [, host] = RUNNERS;
  const { executor, first } = await setUp(host.createExecutor);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    (executor as unknown as { stopSession(id: string): boolean }).stopSession(
      'session-idle',
    );
    first.signalCode = 'SIGTERM';
    first.emit('exit', null, 'SIGTERM');
    vi.advanceTimersByTime(10_000);
    expect(first.kill).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
