import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalPage } from './terminal';

const startAdminTerminalMock = vi.fn();
const stopAdminTerminalMock = vi.fn();

vi.mock('../api/client', () => ({
  adminTerminalSocketUrl: (_token: string, sessionId: string) =>
    `ws://gateway.example/terminal/${sessionId}`,
  startAdminTerminal: (...args: unknown[]) => startAdminTerminalMock(...args),
  stopAdminTerminal: (...args: unknown[]) => stopAdminTerminalMock(...args),
}));

vi.mock('../auth', () => ({
  useAuth: () => ({ token: 'test-token' }),
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 120;
    rows = 32;
    loadAddon() {}
    open() {}
    focus() {}
    onData() {}
    write() {}
    writeln() {}
    dispose() {}
  },
}));

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));

class FakeWebSocket extends EventTarget {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];

  constructor(readonly url: string) {
    super();
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
  }

  serverOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event('open'));
  }

  serverMessage(payload: unknown) {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(payload) }),
    );
  }

  serverClose() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function statusText(): string {
  return document.querySelector('.status-pill')?.textContent ?? '';
}

async function startRunningTerminal(): Promise<FakeWebSocket> {
  startAdminTerminalMock.mockResolvedValue({ sessionId: 'session-1' });
  render(<TerminalPage />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  });
  const socket = FakeWebSocket.instances.at(-1);
  if (!socket) throw new Error('socket was not opened');
  act(() => socket.serverOpen());
  expect(statusText()).toBe('running');
  return socket;
}

describe('TerminalPage', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    startAdminTerminalMock.mockReset();
    stopAdminTerminalMock.mockReset();
    stopAdminTerminalMock.mockResolvedValue({ stopped: true });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows closed after a service shutdown frame and socket close', async () => {
    const socket = await startRunningTerminal();

    act(() => {
      socket.serverMessage({ type: 'shutdown', restartExpectedMs: 5_000 });
      socket.serverClose();
    });

    expect(statusText()).toBe('closed');
    expect(screen.getByRole('button', { name: 'Start' })).toHaveProperty(
      'disabled',
      false,
    );
  });

  it('treats a websocket error as closed, not running', async () => {
    const socket = await startRunningTerminal();

    act(() => {
      socket.dispatchEvent(new Event('error'));
    });

    expect(statusText()).toBe('closed');
    expect(screen.getByText('Terminal websocket failed.')).toBeTruthy();
  });

  it('keeps Stop during starting: no socket opens and the late session is stopped', async () => {
    const pending = deferred<{ sessionId: string }>();
    startAdminTerminalMock.mockReturnValue(pending.promise);
    render(<TerminalPage />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    });
    expect(statusText()).toBe('starting');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
    expect(statusText()).toBe('idle');

    await act(async () => {
      pending.resolve({ sessionId: 'late-session' });
    });

    expect(statusText()).toBe('idle');
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(stopAdminTerminalMock).toHaveBeenCalledWith(
      'test-token',
      'late-session',
    );
  });
});
