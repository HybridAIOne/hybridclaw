import fs from 'node:fs';
import path from 'node:path';
import { AGENT_LIFECYCLE } from '@hybridclaw/contracts/agent-io';
import { ipcOutputFileName } from '@hybridclaw/shared/ipc-output-files';
import { IPC_RECONCILE_INTERVAL_MS } from '@hybridclaw/shared/ipc-wakeup';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { mockIpcWatcher } from './helpers/ipc-watcher.js';
import {
  baseRequest,
  type FakeWorker,
  firstInput,
  makeFakeWorker,
  okOutput,
  RUNNER_MODES,
  type RunnerMode,
  useRunnerModes,
} from './helpers/worker-runner-modes.js';

const startRunner = useRunnerModes('hybridclaw-refused-input-');
const sessionId = 'session-idle';
const turn = { ...baseRequest, sessionId };
const shutdown = `${AGENT_LIFECYCLE.shutdownPrefix} (idle timeout)`;
afterEach(() => {
  vi.useRealTimers();
});

function exitCleanly(worker: FakeWorker): void {
  worker.exitCode = 0;
  worker.emit('exit', 0, null);
  worker.emit('close', 0, null);
}

// Use the real authenticated writer, output reader and IPC directory. The
// process double answers stdin only, leaving file consumption to the test.
async function setUp(mode: RunnerMode, holdReplacement = false) {
  function reply(requestId: string) {
    fs.writeFileSync(
      path.join(ipcPath, ipcOutputFileName(requestId)),
      JSON.stringify(okOutput()),
    );
  }
  const { runner, workers, readOutput, writeInput } = await startRunner(mode, {
    makeWorker() {
      const worker = Object.assign(makeFakeWorker(), { signalCode: null });
      worker.stdin.write.mockImplementation((line: string) => {
        if (!holdReplacement || workers.length === 1)
          reply(JSON.parse(line).requestId);
        return true;
      });
      return worker;
    },
  });
  const ipc = await vi.importActual<typeof import('../src/infra/ipc.js')>(
    '../src/infra/ipc.js',
  );
  readOutput.mockImplementation(ipc.readOutput);
  const { ipcPath } = ipc.getSessionPaths(sessionId, turn.agentId);
  await expect(runner.exec(turn)).resolves.toMatchObject({ status: 'success' });
  return {
    runner,
    workers,
    first: workers[0],
    input: path.join(ipcPath, 'input.json'),
    reply,
    writeInput,
  };
}

const traces = [
  { signals: 'silent', lines: [] },
  { signals: 'retire', lines: [shutdown] },
  {
    signals: 'start → retire → ready',
    lines: [AGENT_LIFECYCLE.requestStart, shutdown, AGENT_LIFECYCLE.ready],
  },
].flatMap((observations) =>
  [
    'unread',
    'taken',
    'withdrawal fails',
    'abort',
    'stop',
    'stopAll',
    'deadline',
    'timeout',
    'late stopAll',
  ].map((event) => ({
    ...observations,
    event,
  })),
);

describe.each(RUNNER_MODES)('$mode runner', (mode) => {
  test.each(traces)(
    'dispatch → $signals → $event',
    async ({ lines, event }) => {
      const { runner, workers, first, input, writeInput } = await setUp(mode);
      const controller = new AbortController();
      // Suppress OS wakeups so exit and expiry race on the same reconciliation.
      mockIpcWatcher();
      vi.useFakeTimers();
      const pending = runner.exec({
        ...turn,
        executionDeadlineAtMs:
          event === 'deadline'
            ? Date.now() + IPC_RECONCILE_INTERVAL_MS
            : undefined,
        inactivityTimeoutMs:
          event === 'timeout' ? IPC_RECONCILE_INTERVAL_MS : undefined,
        abortSignal: controller.signal,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(fs.existsSync(input)).toBe(true);
      for (const line of lines)
        first.stderr.emit('data', Buffer.from(`${line}\n`));
      if (event === 'unread') {
        await vi.advanceTimersByTimeAsync(IPC_RECONCILE_INTERVAL_MS);
        expect(fs.existsSync(input)).toBe(true);
      }
      expect(runner.getInFlightSessionIds()).toEqual([sessionId]);
      expect(workers).toHaveLength(1);
      if (event === 'taken') fs.unlinkSync(input);
      if (event === 'withdrawal fails') {
        fs.unlinkSync(input);
        fs.mkdirSync(input); // unlink must fail even when the path exists
      }
      if (event === 'abort') controller.abort();
      if (event === 'stop') runner.stopSession(sessionId);
      if (event === 'stopAll') runner.stopAll();
      exitCleanly(first);
      if (event === 'late stopAll') runner.stopAll();
      await vi.advanceTimersByTimeAsync(IPC_RECONCILE_INTERVAL_MS);
      const output = await pending;
      const retry = event === 'unread';
      expect(workers).toHaveLength(retry ? 2 : 1);
      expect(writeInput).toHaveBeenCalledOnce();
      expect(runner.getInFlightSessionCount()).toBe(0);
      if (retry) {
        expect(output.status).toBe('success');
        expect(workers[1].stdin.write).toHaveBeenCalledOnce();
        expect(fs.existsSync(input)).toBe(false);
      } else {
        expect(output).toMatchObject({ status: 'error', result: null });
        if (event === 'taken' || event === 'withdrawal fails')
          expect(output.recovery?.kind).toBe('refused');
      }
    },
  );

  test('retire → queue A and B → late close → finish A → run B', async () => {
    const { runner, workers, first, input, reply, writeInput } = await setUp(
      mode,
      true,
    );
    first.stderr.emit(
      'data',
      Buffer.from(`${shutdown}\n${AGENT_LIFECYCLE.ready}\n`),
    );
    const a = runner.exec(turn);
    const b = runner.exec(turn);
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    exitCleanly(first);
    expect(runner.getInFlightSessionIds()).toEqual([sessionId]);
    expect(writeInput).not.toHaveBeenCalled();
    reply(String(firstInput(workers[1]).requestId));
    await expect(a).resolves.toMatchObject({ status: 'success' });
    await vi.waitFor(() => expect(fs.existsSync(input)).toBe(true));
    const { body } = JSON.parse(fs.readFileSync(input, 'utf8'));
    fs.unlinkSync(input);
    reply(JSON.parse(body).requestId);
    await expect(b).resolves.toMatchObject({ status: 'success' });
    expect(workers).toHaveLength(2);
    expect(runner.getActiveSessionIds()).toEqual([sessionId]);
  });
});

test('hostRunner kills a worker that outlives the SIGTERM grace period', async () => {
  const { runner, first } = await setUp(RUNNER_MODES[1]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  runner.stopSession(sessionId);
  expect(first.kill).toHaveBeenCalledWith('SIGTERM');
  vi.advanceTimersByTime(9_999);
  expect(first.kill).not.toHaveBeenCalledWith('SIGKILL');
  vi.advanceTimersByTime(1);
  expect(first.kill).toHaveBeenCalledWith('SIGKILL');
});

test('hostRunner does not kill a worker that exited on SIGTERM', async () => {
  const { runner, first } = await setUp(RUNNER_MODES[1]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  runner.stopSession(sessionId);
  first.emit('exit', null, 'SIGTERM');
  vi.advanceTimersByTime(10_000);
  expect(first.kill).toHaveBeenCalledTimes(1);
});
