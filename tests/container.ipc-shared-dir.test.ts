import fs from 'node:fs';
import path from 'node:path';
import {
  encodeAuthenticatedInput,
  IPC_MAC_PURPOSES,
} from '@hybridclaw/shared/ipc-input-auth';
import { encodeSteerNote } from '@hybridclaw/shared/steer-inbox';
import { beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { mockIpcWatcher } from './helpers/ipc-watcher.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

// Two agent input readers on one session IPC dir: `stale` is a worker the
// gateway already stopped whose exit has not landed, `current` its
// replacement. Each holds its own per-worker secret.
const makeTempDir = useTempDir('hybridclaw-ipc-shared-dir-');
useCleanMocks({
  restoreAllMocks: true,
  resetModules: true,
  unstubAllEnvs: true,
  cleanup() {
    vi.useRealTimers();
  },
});

type IpcModule = typeof import('../container/src/ipc.js');
const STALE_SECRET = 'stale-worker-key';
const CURRENT_SECRET = 'current-worker-key';
let inputPath: string;
let stale: IpcModule;
let current: IpcModule;
let errors: MockInstance<typeof console.error>;

async function loadReader(secret: string): Promise<IpcModule> {
  vi.resetModules();
  mockIpcWatcher();
  const reader = await import('../container/src/ipc.js');
  reader.setIpcAuthSecret(secret);
  return reader;
}

beforeEach(async () => {
  const dir = makeTempDir();
  vi.stubEnv('HYBRIDCLAW_AGENT_IPC_DIR', dir);
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  stale = await loadReader(STALE_SECRET);
  current = await loadReader(CURRENT_SECRET);
  inputPath = path.join(dir, 'input.json');
  vi.useFakeTimers();
});

// Give each reader one deterministic poll, including when it rejects the file.
async function poll(reader: IpcModule) {
  const pending = reader.waitForInput(5);
  await vi.advanceTimersByTimeAsync(5);
  return pending;
}

function inputFor(secret: string, requestId: string): string {
  return encodeAuthenticatedInput(
    secret,
    JSON.stringify({ sessionId: 'session-a', requestId, messages: [] }),
    IPC_MAC_PURPOSES.input,
  );
}

test('a stale worker that polls first never destroys its replacement input', async () => {
  for (let i = 0; i < 50; i += 1) {
    fs.writeFileSync(inputPath, inputFor(CURRENT_SECRET, `request-${i}`));
    await expect(poll(stale)).resolves.toBeNull();
    expect(fs.existsSync(inputPath)).toBe(true);
    await expect(poll(current)).resolves.toMatchObject({
      requestId: `request-${i}`,
    });
    expect(fs.existsSync(inputPath)).toBe(false);
  }
});

test('an input the worker cannot verify is left in place and logged once', async () => {
  fs.writeFileSync(inputPath, JSON.stringify({ messages: [] }));
  for (let i = 0; i < 3; i += 1) {
    await expect(poll(current)).resolves.toBeNull();
  }
  expect(fs.existsSync(inputPath)).toBe(true);
  expect(
    errors.mock.calls.filter(([line]) =>
      String(line).includes('ignored unauthenticated input'),
    ),
  ).toHaveLength(1);

  // The gateway's next authenticated write replaces it and is taken.
  fs.writeFileSync(inputPath, inputFor(CURRENT_SECRET, 'request-1'));
  await expect(poll(current)).resolves.toMatchObject({
    requestId: 'request-1',
  });
});

test('a gateway-signed steering note copied to input.json never becomes a turn', async () => {
  const note = encodeSteerNote(CURRENT_SECRET, {
    requestId: 'request-1',
    id: 'note-1',
    content: 'please also check tests',
  });
  // Sanity: the reader still accepts the note as a note.
  expect(current.decodeSteerNoteFile('request-1', note)).toEqual({
    id: 'note-1',
    content: 'please also check tests',
  });
  fs.writeFileSync(inputPath, note);
  await expect(poll(current)).resolves.toBeNull();
});
