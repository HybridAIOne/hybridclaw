import { expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const makeTempHome = useTempDir('hybridclaw-approval-mode-');

useCleanMocks({
  restoreAllMocks: true,
  unstubAllEnvs: true,
  resetModules: true,
});

async function setup(sessionId: string) {
  vi.stubEnv('HOME', makeTempHome());
  vi.resetModules();
  const db = await import('../src/memory/db.ts');
  const { memoryService } = await import('../src/memory/memory-service.ts');
  const gateway = await import('../src/gateway/gateway-service.ts');
  db.initDatabase({ quiet: true });
  memoryService.getOrCreateSession(sessionId, null, 'web');
  const run = (...args: string[]) =>
    gateway.handleGatewayCommand({
      sessionId,
      guildId: null,
      channelId: 'web',
      userId: 'user_a',
      args: ['approvals', ...args],
    });
  const effective = () =>
    gateway.getGatewaySessionContextUsage(sessionId).approvalMode;
  return { db, memoryService, run, effective };
}

test('approvals mode defaults to auto and persists a change with an audit record', async () => {
  const { db, memoryService, run, effective } = await setup('s-mode');

  expect((await run('mode')).text).toContain('Current: auto');
  expect(effective()).toBe('auto');

  const updated = await run('mode', 'ask');
  expect(updated.kind).toBe('info');
  expect(memoryService.getSessionById('s-mode')?.approval_mode).toBe('ask');
  expect(effective()).toBe('ask');
  expect(JSON.parse((await run('mode', '--json')).text)).toEqual({
    approvalMode: 'ask',
  });
  expect(JSON.parse((await run('mode', 'auto', '--json')).text)).toEqual({
    approvalMode: 'auto',
  });
  await run('mode', 'ask');

  const { flushAuditTrail } = await import('../src/audit/audit-trail.ts');
  await flushAuditTrail();
  const audit = db
    .getRecentStructuredAuditForSession('s-mode')
    .filter((entry) => entry.event_type === 'approval.mode_changed');
  expect(audit).toHaveLength(3);
  expect(JSON.parse(audit[0].payload)).toMatchObject({
    from: 'auto',
    to: 'ask',
    user_id: 'user_a',
  });
});

test.each([[['mode', 'yolo']], [['list']], [[]]])(
  'approvals %j is rejected without changing the mode',
  async (args) => {
    const { memoryService, run } = await setup('s-bad');
    expect((await run(...args)).kind).toBe('error');
    expect(memoryService.getSessionById('s-bad')?.approval_mode).toBe('auto');
  },
);

test('a running full-auto loop forces full access regardless of the stored mode', async () => {
  const { db, memoryService, run, effective } = await setup('s-loop');
  await run('mode', 'ask');
  db.updateSessionFullAuto('s-loop', { enabled: true });

  expect(effective()).toBe('full');
  expect((await run('mode')).text).toContain('/fullauto off');
  const result = await run('mode', 'auto', '--json');
  expect(result.kind).toBe('plain');
  expect(JSON.parse(result.text)).toEqual({ approvalMode: 'full' });
  expect(effective()).toBe('full');
  expect(memoryService.getSessionById('s-loop')?.approval_mode).toBe('auto');
});

test('learning is persisted, audited, and remains effective during full-auto', async () => {
  const { db, memoryService, run, effective } = await setup('s-learning');
  expect(JSON.parse((await run('mode', 'learning', '--json')).text)).toEqual({
    approvalMode: 'learning',
  });
  expect(memoryService.getSessionById('s-learning')?.approval_mode).toBe(
    'learning',
  );
  db.updateSessionFullAuto('s-learning', { enabled: true });
  expect(effective()).toBe('learning');
  const { resolveSessionApprovalMode } = await import(
    '../src/gateway/approval-mode.js'
  );
  expect(
    resolveSessionApprovalMode(
      memoryService.getSessionById('s-learning')!,
      true,
    ),
  ).toBe('learning');
  const { flushAuditTrail } = await import('../src/audit/audit-trail.js');
  await flushAuditTrail();
  const event = db
    .getRecentStructuredAuditForSession('s-learning')
    .find((row) => row.event_type === 'approval.mode_changed');
  expect(JSON.parse(event?.payload || '{}')).toMatchObject({
    from: 'auto',
    to: 'learning',
    user_id: 'user_a',
  });
});

test('a phone or a credential without the policy action cannot stop the asking', async () => {
  const { memoryService } = await setup('s-phone');
  const gateway = await import('../src/gateway/gateway-service.ts');
  const run = (extra: object, ...args: string[]) =>
    gateway.handleGatewayCommand({
      sessionId: 's-phone',
      guildId: null,
      channelId: 'web',
      userId: 'user_a',
      args,
      ...extra,
    });
  const phone = { client: 'mobile' as const };
  const scoped = { adminActions: ['admin.approvals.read'] };
  for (const caller of [phone, scoped]) {
    for (const mode of ['full', 'learning']) {
      expect((await run(caller, 'approvals', 'mode', mode)).kind).toBe('error');
    }
    expect((await run(caller, 'fullauto', 'on')).kind).toBe('error');
    expect((await run(caller, 'fullauto', 'keep going')).kind).toBe('error');
  }
  const session = memoryService.getSessionById('s-phone');
  expect(session?.approval_mode).not.toBe('full');
  expect(session?.approval_mode).not.toBe('learning');
  expect(session?.full_auto_enabled).toBeFalsy();

  // Asking more often stays open to both.
  expect((await run(phone, 'approvals', 'mode', 'ask')).kind).toBe('info');
  expect((await run(scoped, 'approvals', 'mode', 'auto')).kind).toBe('info');
  // A credential that may write the policy keeps the choice.
  expect(
    (
      await run(
        { adminActions: ['admin.policy.write'] },
        'approvals',
        'mode',
        'full',
      )
    ).kind,
  ).toBe('info');
});
