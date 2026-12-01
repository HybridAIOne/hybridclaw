import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceSession } from './use-voice-session';

const { FakePipeline, pipelines } = vi.hoisted(() => {
  const pipelines: Array<{
    stopped: number;
    resolveStart: () => void;
    rejectStart: (error: Error) => void;
  }> = [];
  class FakePipeline {
    stopped = 0;
    resolveStart: () => void = () => {};
    rejectStart: (error: Error) => void = () => {};
    constructor() {
      pipelines.push(this);
    }
    start(): Promise<void> {
      return new Promise((resolve, reject) => {
        this.resolveStart = resolve;
        this.rejectStart = reject;
      });
    }
    stop(): void {
      this.stopped += 1;
    }
    playAudio(): void {}
    clearPlayback(): void {}
  }
  return { FakePipeline, pipelines };
});

vi.mock('./voice-audio', () => ({ VoiceAudioPipeline: FakePipeline }));

class FakeSocket extends EventTarget {
  static OPEN = 1;
  readyState = 0;
  send = vi.fn();
  close = vi.fn();
}

describe('useVoiceSession', () => {
  const sockets: FakeSocket[] = [];

  beforeEach(() => {
    pipelines.length = 0;
    sockets.length = 0;
    vi.stubGlobal(
      'WebSocket',
      class extends FakeSocket {
        constructor() {
          super();
          sockets.push(this);
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('releases the mic and opens no socket when stopped while the mic opens', async () => {
    const { result } = renderHook(() => useVoiceSession({ sessionId: 's1' }));
    let started: Promise<void> = Promise.resolve();
    act(() => {
      started = result.current.start();
    });
    act(() => result.current.stop());
    await act(async () => {
      pipelines[0]?.resolveStart();
      await started;
    });

    expect(pipelines).toHaveLength(1);
    expect(pipelines[0]?.stopped).toBeGreaterThanOrEqual(2);
    expect(sockets).toHaveLength(0);
    expect(result.current.status).toBe('ended');
  });

  it('does not open a second mic when started twice while the first opens', async () => {
    const { result } = renderHook(() => useVoiceSession({ sessionId: 's1' }));
    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.start();
    });
    await act(async () => {
      await result.current.start();
    });
    await act(async () => {
      pipelines[0]?.resolveStart();
      await first;
    });

    expect(pipelines).toHaveLength(1);
    expect(sockets).toHaveLength(1);
  });

  it('keeps a stopped call ended when a denied mic prompt settles late', async () => {
    const { result } = renderHook(() => useVoiceSession({ sessionId: 's1' }));
    let started: Promise<void> = Promise.resolve();
    act(() => {
      started = result.current.start();
    });
    act(() => result.current.stop());
    await act(async () => {
      pipelines[0]?.rejectStart(new Error('denied'));
      await started;
    });

    expect(result.current.status).toBe('ended');
    expect(result.current.error).toBeNull();
  });
});
