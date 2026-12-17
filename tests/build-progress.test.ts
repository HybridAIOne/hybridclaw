import { expect, test, vi } from 'vitest';
import { createBuildProgress } from '../src/infra/build-progress.js';
import { startProgressIndicator } from '../src/infra/progress-indicator.js';
import { useCleanMocks } from './test-utils.js';

useCleanMocks({
  restoreAllMocks: true,
  unstubAllEnvs: true,
  cleanup: () => {
    vi.useRealTimers();
  },
});

test('split BuildKit steps resume the other active stage and count cache hits once', () => {
  const build = createBuildProgress();
  build.write('#3 [internal] load build definition\n#4 [builder  2/');
  expect(build.label()).toBe('');
  build.write('11] COPY . .\r\n#5 [runtime-lite 4/12] RUN npm ci\n');
  expect(build.label()).toBe('runtime-lite 4/12 RUN · 0 cached');
  build.write('#5 CACH');
  build.write('ED\r\n#5 CACHED\n#3 DONE 0.1s\n');
  expect(build.label()).toBe('builder 2/11 COPY · 1 cached');
  build.write('#4 DONE 1.2s\n#6 exporting to image\n');
  expect(build.label()).toBe('exporting image · 1 cached');
  build.write('#6 DONE 0.1s\n');
  expect(build.label()).not.toContain('exporting');
});

test('ignores legacy output, command arguments, control codes and oversized log lines', () => {
  const build = createBuildProgress();
  build.write('Step 1/2 : FROM image\n#8 [stage\x1b[2J 1/2] RUN cmd\n');
  expect(build.label()).toBe('');
  build.write('#8 [2/2] RUN echo test-key\x1b[2J\n#8 0.123 ');
  build.write('x'.repeat(65536));
  build.write('#9 [other 3/4] COPY . .\n#8 0.234 test-key\n');
  expect(build.label()).toBe('2/2 RUN · 0 cached');
  build.write('#8 ERROR: exit code 1\n');
  expect(build.label()).toBe('');
});

test('a live build keeps one elapsed timer, fits the terminal and stops on failure', () => {
  vi.useFakeTimers();
  vi.stubEnv('VITEST', '');
  vi.stubEnv('HYBRIDCLAW_NO_SPINNER', '0');
  const write = vi.fn();
  const stream = {
    isTTY: true,
    columns: 34,
    write,
  } as unknown as NodeJS.WriteStream;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const build = createBuildProgress();
  const indicator = startProgressIndicator(
    () => build.label() || 'building',
    stream,
  );
  expect(write).toHaveBeenLastCalledWith(expect.stringContaining('building'));
  vi.advanceTimersByTime(59000);
  build.write('#12 [runtime-lite 4/19] RUN echo test-key\n');
  vi.advanceTimersByTime(2100);
  const frame = write.mock.lastCall?.[0];
  expect(frame).toContain('runtime-lite 4/19 RUN');
  expect(frame).toContain('…');
  expect(frame).toContain('(1m01s)');
  indicator.fail('failed');
  const frames = write.mock.calls.length;
  vi.advanceTimersByTime(1000);
  expect(write).toHaveBeenCalledTimes(frames);
});

test('plain output logs only the initial label and result', () => {
  vi.stubEnv('HYBRIDCLAW_NO_SPINNER', '1');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const build = createBuildProgress();
  const indicator = startProgressIndicator(() => build.label() || 'building');
  build.write('#2 [1/2] RUN cmd\n#2 CACHED\n');
  indicator.succeed('ready');
  expect(log.mock.calls).toEqual([['building'], ['ready']]);
});
