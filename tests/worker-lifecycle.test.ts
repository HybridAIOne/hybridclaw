import { expect, test, vi } from 'vitest';
import { WorkerLifecycle } from '../src/infra/worker-lifecycle.js';

const activity = () => ({ lastActivityMs: 0, notify: vi.fn() });

test('a spare is claimed once and cannot execute before it has an owner', () => {
  const worker = new WorkerLifecycle(null);
  expect(() => worker.begin('request', activity())).toThrow();
  worker.claim('session');
  expect(() => worker.claim('other')).toThrow();
  worker.begin('request', activity());
  expect(() => worker.begin('other', activity())).toThrow();
  expect(worker.owner).toEqual({ kind: 'session', sessionId: 'session' });
});

// A owns the lease when B arrives. Interleave callbacks from the original
// process on either side of the handoff, including a repeated finalizer.
const events = ['ready', 'retire', 'stop', 'exit'] as const;
function apply(worker: WorkerLifecycle, event: (typeof events)[number]) {
  switch (event) {
    case 'ready':
      return worker.ready(100);
    case 'retire':
      return worker.retire();
    case 'stop':
      return worker.stop();
    case 'exit':
      return worker.exit('closed');
  }
}

test.each(events.flatMap((early) => events.map((late) => ({ early, late }))))(
  'A → $early → finish A → B → $late → stale finish A',
  ({ early, late }) => {
    const original = new WorkerLifecycle('session');
    const a = activity();
    const b = activity();
    original.begin('A', a);
    apply(original, early);
    expect(original.activity).toBe(a);
    expect(a.notify).toHaveBeenCalledTimes(early === 'ready' ? 1 : 0);
    expect(() => original.begin('B', b)).toThrow();
    expect(original.finish('A')).toBe(true);
    expect(original.reusable).toBe(early === 'ready');

    const current = original.reusable
      ? original
      : new WorkerLifecycle('session');
    current.begin('B', b);
    apply(original, late);
    expect(original.finish('A')).toBe(false);
    expect(current.activity).toBe(b);
    expect(current.finish('B')).toBe(true);
    expect(current.activity).toBeUndefined();
    expect(current.reusable).toBe(current !== original || late === 'ready');
    expect(original.reusable).toBe(early === 'ready' && late === 'ready');
    if (!original.reusable)
      expect(() => original.begin('C', activity())).toThrow();
    expect(original.exitedWithoutStop).toBe(
      early === 'exit' || (late === 'exit' && early !== 'stop'),
    );
  },
);

test('a worker that announced its shutdown takes no request, yet stop still reaches it', () => {
  const worker = new WorkerLifecycle('session');
  worker.ready(100);
  worker.retire();
  expect(worker.reusable).toBe(false);
  worker.ready(200);
  expect(worker.phase).toBe('retiring');
  expect(() => worker.begin('request', activity())).toThrow();
  expect(worker.stop()).toBe(true);
  expect(worker.stop()).toBe(false);
});

test('a shutdown announced mid-request keeps its lease until the request finishes', () => {
  const worker = new WorkerLifecycle('session');
  const progress = activity();
  worker.begin('request', progress);
  worker.retire();
  expect(worker.activity).toBe(progress);
  expect(worker.finish('request')).toBe(true);
  expect(worker.phase).toBe('retiring');
  expect(worker.activity).toBeUndefined();
});

test('a gateway stop is not undone by the agent announcing its own shutdown', () => {
  const worker = new WorkerLifecycle('session');
  worker.stop();
  worker.retire();
  expect(worker.phase).toBe('stopping');
});
