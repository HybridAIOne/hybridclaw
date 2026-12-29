import { spawnSync } from 'node:child_process';
import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
});

async function protect(uid: number, status: number) {
  process.getuid = vi.fn(() => uid);
  vi.mocked(spawnSync).mockReturnValue({ status } as never);
  const { protectParentProcess } = await import(
    '@hybridclaw/shared/protected-spawn'
  );
  return (boundary: 'worker' | 'shell') =>
    protectParentProcess(boundary, 'bash', ['-c', 'true']);
}

test('a root worker and its shell each drop a different capability', async () => {
  const run = await protect(0, 0);
  const dropped = (['worker', 'shell'] as const).map((boundary) => {
    const { command, args } = run(boundary);
    expect(command).toBe('setpriv');
    expect(args.slice(-3)).toEqual(['bash', '-c', 'true']);
    return args[1];
  });
  expect(new Set(dropped).size).toBe(2);
});

test('the command runs unchanged without root or where setpriv is refused', async () => {
  const unchanged = { command: 'bash', args: ['-c', 'true'] };
  expect((await protect(1000, 0))('worker')).toEqual(unchanged);
  vi.resetModules();
  expect((await protect(0, 1))('worker')).toEqual(unchanged);
});
