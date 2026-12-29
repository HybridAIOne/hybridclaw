import fs from 'node:fs';
import path from 'node:path';
import {
  encodeAuthenticatedInput,
  IPC_MAC_PURPOSES,
} from '@hybridclaw/shared/ipc-input-auth';
import { ipcOutputFileName } from '@hybridclaw/shared/ipc-output-files';
import { beforeEach, expect, test, vi } from 'vitest';
import type { ContainerOutput } from '../container/src/types.js';
import { mockIpcWatcher } from './helpers/ipc-watcher.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

let watcher: ReturnType<typeof mockIpcWatcher>;
beforeEach(() => {
  watcher = mockIpcWatcher();
});

const WORKER_SECRET = 'worker-secret';

const makeTempDir = useTempDir('hybridclaw-container-ipc-');
useCleanMocks({
  restoreAllMocks: true,
  resetModules: true,
  unstubAllEnvs: true,
});

test.each([
  ['writeOutput', ipcOutputFileName('request-1')],
  ['writeHealthOutput', 'health-output.json'],
] as const)(
  '%s never shows a poller a half-written %s',
  async (writer, name) => {
    const ipcDir = makeTempDir();
    vi.stubEnv('HYBRIDCLAW_AGENT_IPC_DIR', ipcDir);
    const ipc = await import('../container/src/ipc.js');
    const target = path.join(ipcDir, name);
    const writeFileSync = fs.writeFileSync;
    const polled: Array<string | null> = [];
    // writeFileSync creates its file before the contents land. Hold each write
    // in that state and record what a poller of the target reads meanwhile.
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
      writeFileSync(file, '', options);
      polled.push(
        fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null,
      );
      writeFileSync(file, data, { flag: 'w' });
    });
    const output: ContainerOutput = {
      status: 'success',
      result: 'ok',
      toolsUsed: [],
    };

    if (writer === 'writeOutput') ipc.writeOutput(output, 'request-1');
    else ipc.writeHealthOutput(output);

    expect(polled).toEqual([null]);
    expect(fs.readFileSync(target, 'utf8')).toBe(JSON.stringify(output));
    expect(fs.readdirSync(ipcDir)).toEqual([name]);
  },
);

test.each([
  {
    name: 'input.json',
    write: (ipcDir: string) =>
      fs.writeFileSync(
        path.join(ipcDir, 'input.json'),
        encodeAuthenticatedInput(
          WORKER_SECRET,
          JSON.stringify({
            sessionId: 'session-a',
            messages: [],
            visualMediaAllowed: false,
            primaryModelSupportsVisualMedia: true,
          }),
          IPC_MAC_PURPOSES.input,
        ),
      ),
    expected: {
      sessionId: 'session-a',
      visualMediaAllowed: false,
      primaryModelSupportsVisualMedia: true,
    },
  },
  {
    name: 'health-input.json',
    write: (ipcDir: string) =>
      fs.writeFileSync(
        path.join(ipcDir, 'health-input.json'),
        JSON.stringify({ healthCheck: { nonce: 'n1' } }),
      ),
    expected: { healthCheck: { nonce: 'n1' } },
  },
])(
  'once shutdown starts, waitForInput leaves $name for the replacement agent',
  async ({ name, write, expected }) => {
    const ipcDir = makeTempDir();
    vi.stubEnv('HYBRIDCLAW_AGENT_IPC_DIR', ipcDir);
    const { waitForInput, setIpcAuthSecret } = await import(
      '../container/src/ipc.js'
    );
    const { startShutdown } = await import(
      '../container/src/shutdown-latch.js'
    );
    setIpcAuthSecret(WORKER_SECRET);
    write(ipcDir);
    await expect(waitForInput(1_000)).resolves.toMatchObject(expected);

    const waiting = waitForInput(5_000);
    void startShutdown(() => new Promise<never>(() => {}));
    write(ipcDir);
    watcher.notify();

    await expect(waiting).resolves.toBeNull();
    expect(fs.readdirSync(ipcDir)).toEqual([name]);
  },
);

test.each([5_000, 5_010, 5_030])(
  'a worker idle for %ims picks up the next turn on notification before reconciliation',
  async (landsAtMs) => {
    const ipcDir = makeTempDir();
    vi.stubEnv('HYBRIDCLAW_AGENT_IPC_DIR', ipcDir);
    vi.useFakeTimers();
    try {
      const { waitForInput, setIpcAuthSecret } = await import(
        '../container/src/ipc.js'
      );
      setIpcAuthSecret(WORKER_SECRET);
      setTimeout(() => {
        fs.writeFileSync(
          path.join(ipcDir, 'input.json'),
          encodeAuthenticatedInput(
            WORKER_SECRET,
            JSON.stringify({ sessionId: 'session-a', messages: [] }),
            IPC_MAC_PURPOSES.input,
          ),
        );
        watcher.notify();
      }, landsAtMs);
      let settled = false;
      const waiting = waitForInput(60_000).finally(() => {
        settled = true;
      });

      // Notification wakes the reader before its next reconciliation.
      await vi.advanceTimersByTimeAsync(landsAtMs + 1);

      expect(settled).toBe(true);
      await expect(waiting).resolves.toMatchObject({ sessionId: 'session-a' });
    } finally {
      vi.useRealTimers();
    }
  },
);
