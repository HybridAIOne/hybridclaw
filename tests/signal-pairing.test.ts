import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const spawnMock = vi.fn();

vi.mock('node:child_process', () => ({
  spawn: spawnMock,
  spawnSync: vi.fn(() => ({
    status: 0,
    stdout: 'signal-cli 0.14.7\n',
    stderr: '',
    error: undefined,
  })),
}));

vi.mock('qrcode-terminal', () => ({
  default: {
    generate: vi.fn(
      (
        input: string,
        _options: { small?: boolean },
        callback: (rendered: string) => void,
      ) => callback(`qr:${input}`),
    ),
  },
}));

function createFakeSignalCliProcess() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    killed: boolean;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = vi.fn(() => {
    child.killed = true;
    return true;
  });
  return child;
}

describe('Signal pairing', () => {
  beforeEach(async () => {
    vi.resetModules();
    spawnMock.mockReset();
  });

  test('starts signal-cli link and renders the pairing QR from the link URI', async () => {
    const child = createFakeSignalCliProcess();
    spawnMock.mockReturnValue(child);
    const { getSignalLinkState, startSignalLink } = await import(
      '../src/channels/signal/pairing.ts'
    );

    expect(
      startSignalLink({
        cliPath: '/usr/local/bin/signal-cli',
        deviceName: 'HybridClaw Test',
      }),
    ).toMatchObject({ status: 'starting' });

    expect(spawnMock).toHaveBeenCalledWith(
      '/usr/local/bin/signal-cli',
      ['link', '-n', 'HybridClaw Test'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    child.stdout.emit(
      'data',
      'Open this link: sgnl://linkdevice?uuid=abc&pub_key=def',
    );

    expect(getSignalLinkState()).toMatchObject({
      status: 'qr',
      pairingUri: 'sgnl://linkdevice?uuid=abc&pub_key=def',
      pairingQrText: 'qr:sgnl://linkdevice?uuid=abc&pub_key=def',
      pairingQrSvg: expect.stringContaining('<svg'),
      error: null,
    });
    expect(getSignalLinkState().pairingQrSvg).toContain(
      'aria-label="Signal linked-device QR"',
    );

    child.emit('close', 0);
    expect(getSignalLinkState()).toMatchObject({
      status: 'complete',
      pairingUri: null,
      pairingQrText: null,
      pairingQrSvg: null,
      error: null,
    });
  });

  test('clears and redacts pairing material when signal-cli fails', async () => {
    const child = createFakeSignalCliProcess();
    spawnMock.mockReturnValue(child);
    const { getSignalLinkState, startSignalLink } = await import(
      '../src/channels/signal/pairing.ts'
    );

    startSignalLink();
    child.stdout.emit(
      'data',
      'Open this link: sgnl://linkdevice?uuid=abc&pub_key=def',
    );
    child.stderr.emit('data', '\nLink request error: StatusCode: 409');
    child.emit('close', 3);

    expect(getSignalLinkState()).toMatchObject({
      status: 'error',
      pairingUri: null,
      pairingQrText: null,
      pairingQrSvg: null,
      error: expect.stringContaining('StatusCode: 409'),
    });
    expect(getSignalLinkState().error).toContain(
      '[Signal linked-device URI redacted]',
    );
    expect(getSignalLinkState().error).not.toContain('sgnl://');
  });

  test('records spawn errors for the admin UI', async () => {
    const child = createFakeSignalCliProcess();
    spawnMock.mockReturnValue(child);
    const { getSignalLinkState, startSignalLink } = await import(
      '../src/channels/signal/pairing.ts'
    );

    startSignalLink();
    child.emit('error', new Error('signal-cli not found'));

    expect(getSignalLinkState()).toMatchObject({
      status: 'error',
      pairingUri: null,
      pairingQrText: null,
      pairingQrSvg: null,
      error: 'signal-cli not found',
    });
  });

  test('a timed-out child that closes late leaves the newer link flow alone', async () => {
    vi.useFakeTimers();
    try {
      const staleChild = createFakeSignalCliProcess();
      const freshChild = createFakeSignalCliProcess();
      spawnMock.mockReturnValueOnce(staleChild).mockReturnValueOnce(freshChild);
      const { getSignalLinkState, startSignalLink } = await import(
        '../src/channels/signal/pairing.ts'
      );

      startSignalLink();
      vi.advanceTimersByTime(180_000);
      expect(staleChild.kill).toHaveBeenCalledWith('SIGTERM');
      expect(getSignalLinkState()).toMatchObject({ status: 'error' });

      startSignalLink();
      freshChild.stdout.emit('data', 'sgnl://linkdevice?uuid=fresh&pub_key=b');
      staleChild.stdout.emit('data', 'sgnl://linkdevice?uuid=stale&pub_key=a');
      staleChild.emit('close', null);

      expect(spawnMock).toHaveBeenCalledTimes(2);
      expect(getSignalLinkState()).toMatchObject({
        status: 'qr',
        pairingUri: 'sgnl://linkdevice?uuid=fresh&pub_key=b',
        error: null,
      });

      freshChild.emit('close', 0);
      expect(getSignalLinkState()).toMatchObject({ status: 'complete' });
    } finally {
      vi.useRealTimers();
    }
  });
});
