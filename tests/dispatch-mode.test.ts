import fs from 'node:fs';
import { modePath } from '@hybridclaw/shared/dispatch-mode';
import { expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.js';

const temp = useTempDir();
useCleanMocks({ unstubAllEnvs: true, resetModules: true });

test('only an explicit local off restores writes across fresh processes and damaged state', async () => {
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', temp());
  const mode = await import('../src/security/dispatch-mode.js');
  expect(mode.isGatewayReadOnly()).toBe(false);
  mode.gatewayReadOnlyCommand(['on']);
  expect(() => mode.gatewayReadOnlyCommand(['off', 'extra'])).toThrow();
  vi.resetModules();
  const fresh = await import('../src/security/dispatch-mode.js');
  expect(fresh.isGatewayReadOnly()).toBe(true);
  fresh.gatewayReadOnlyCommand(['off']);
  expect(fresh.isGatewayReadOnly()).toBe(false);
  const file = modePath(fresh.ensureDispatchDir());
  fs.writeFileSync(file, 'broken');
  expect(fresh.isGatewayReadOnly()).toBe(true);
  fs.unlinkSync(file);
  expect(fresh.isGatewayReadOnly()).toBe(true);
  fs.writeFileSync(`${file}.other`, 'off');
  fs.symlinkSync(`${file}.other`, file);
  expect(fresh.isGatewayReadOnly()).toBe(true);
});

test('a managed worker with missing controls refuses writes', async () => {
  vi.stubEnv('HYBRIDCLAW_AGENT_SANDBOX_MODE', 'container');
  vi.stubEnv('HYBRIDCLAW_DISPATCH_DIR', undefined);
  const { readOnlyDenial } = await import('../container/src/dispatch-mode.js');
  expect(readOnlyDenial({ tier: 'green', writeIntent: true })).toBeTruthy();
});

test('a prepared approval is checked again after an operator stop', async () => {
  const dir = temp();
  vi.stubEnv('HYBRIDCLAW_DISPATCH_DIR', dir);
  const { readOnlyDenial } = await import('../container/src/dispatch-mode.js');
  const write = { tier: 'green', writeIntent: true };
  fs.writeFileSync(modePath(dir), 'off');
  expect(readOnlyDenial(write)).toBeNull();
  fs.writeFileSync(modePath(dir), 'on');
  expect(readOnlyDenial(write)).toBeTruthy();
  expect(readOnlyDenial({ tier: 'yellow', writeIntent: false })).toBeTruthy();
  expect(
    readOnlyDenial({ tier: 'green', baseTier: 'yellow', writeIntent: false }),
  ).toBeTruthy();
  expect(readOnlyDenial({ tier: 'green', writeIntent: false })).toBeNull();
});
