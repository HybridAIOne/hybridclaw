/** A voice call stopped before it connects never opens the mic or a socket. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useVoiceSession } from './use-voice-session';

const pipelines: Array<{
  stop: ReturnType<typeof vi.fn>;
  grant: () => void;
}> = [];

vi.mock('../../api/client', () => ({
  chatVoiceSocketUrl: () => 'ws://localhost/api/chat/voice/stream',
}));
vi.mock('./voice-audio', () => ({
  VoiceAudioPipeline: class {
    stop = vi.fn();
    playAudio = vi.fn();
    clearPlayback = vi.fn();
    start() {
      return new Promise<void>((resolve) => {
        pipelines.push({ stop: this.stop, grant: resolve });
      });
    }
  },
}));

class FakeSocket extends EventTarget {
  static OPEN = 1;
  readyState = 0;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 3;
  });
  constructor() {
    super();
    sockets.push(this);
  }
  frame(data: object) {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(data) }),
    );
  }
}
let sockets: FakeSocket[] = [];

beforeEach(() => {
  pipelines.length = 0;
  sockets = [];
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

test('closing voice while the mic prompt is open cancels the call', async () => {
  const { result } = renderHook(() => useVoiceSession({ sessionId: 's1' }));

  let starting: Promise<void> = Promise.resolve();
  act(() => {
    starting = result.current.start();
  });
  act(() => result.current.stop());
  await act(async () => {
    pipelines[0].grant();
    await starting;
  });

  expect(sockets).toHaveLength(0);
  expect(pipelines[0].stop).toHaveBeenCalled();
  expect(result.current.status).toBe('ended');
});

test('frames from a replaced socket do not change the status', async () => {
  const { result } = renderHook(() => useVoiceSession({ sessionId: 's1' }));

  let starting: Promise<void> = Promise.resolve();
  act(() => {
    starting = result.current.start();
  });
  await act(async () => {
    pipelines[0].grant();
    await starting;
  });
  const first = sockets[0];
  act(() => result.current.stop());

  act(() => {
    first.frame({ type: 'ready' });
    first.dispatchEvent(new Event('error'));
  });

  expect(result.current.status).toBe('ended');
  expect(result.current.error).toBeNull();
});
