import { afterEach, expect, test, vi } from 'vitest';
import { cleanupGatewayRuntime } from './helpers/gateway-test-setup.js';
import { useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hy-pending-');

const originalDataDir = process.env.HYBRIDCLAW_DATA_DIR;

afterEach(async () => {
  await cleanupGatewayRuntime();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  if (originalDataDir) {
    process.env.HYBRIDCLAW_DATA_DIR = originalDataDir;
  } else {
    delete process.env.HYBRIDCLAW_DATA_DIR;
  }
});

test('findPendingApprovalByApprovalId returns stored approvals', async () => {
  const pendingApprovals = await import('../src/gateway/pending-approvals.js');

  await pendingApprovals.setPendingApproval('session-1', {
    approvalId: 'abc123',
    prompt: 'I need your approval before I proceed.',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    userId: 'user-1',
  });

  expect(
    pendingApprovals.findPendingApprovalByApprovalId('abc123'),
  ).toMatchObject({
    sessionId: 'session-1',
    entry: {
      userId: 'user-1',
    },
  });

  const current = pendingApprovals.getPendingApproval('session-1');
  if (current) {
    await pendingApprovals.clearPendingApproval('session-1', {
      approvalId: current.approvalId,
      claimId: current.claimId,
    });
  }
});

test('findPendingApprovalByApprovalId removes expired approvals during lookup', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00Z'));

  const pendingApprovals = await import('../src/gateway/pending-approvals.js');
  const disableButtons = vi.fn().mockResolvedValue(undefined);

  await pendingApprovals.setPendingApproval('session-expired', {
    approvalId: 'dead999',
    prompt: 'expired approval',
    createdAt: Date.now() - 120_000,
    expiresAt: Date.now() - 1,
    userId: 'user-1',
    disableButtons,
    disableTimeout: setTimeout(() => {}, 60_000),
  });

  expect(
    pendingApprovals.findPendingApprovalByApprovalId('dead999'),
  ).toBeNull();
  await Promise.resolve();

  expect(disableButtons).toHaveBeenCalledTimes(1);
  expect(pendingApprovals.getPendingApproval('session-expired')).toBeNull();
});

test('setPendingApproval disables and clears overwritten approval entries', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00Z'));

  const pendingApprovals = await import('../src/gateway/pending-approvals.js');
  let originalTimerFired = false;
  const disableOriginal = vi.fn().mockResolvedValue(undefined);

  await pendingApprovals.setPendingApproval('session-2', {
    approvalId: 'abc124',
    prompt: 'first approval',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    userId: 'user-1',
    disableButtons: disableOriginal,
    disableTimeout: setTimeout(() => {
      originalTimerFired = true;
    }, 1_000),
  });

  await pendingApprovals.setPendingApproval('session-2', {
    approvalId: 'def456',
    prompt: 'second approval',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    userId: 'user-1',
  });

  vi.advanceTimersByTime(1_000);

  expect(disableOriginal).toHaveBeenCalledTimes(1);
  expect(originalTimerFired).toBe(false);
  expect(pendingApprovals.findPendingApprovalByApprovalId('abc124')).toBeNull();
  expect(
    pendingApprovals.findPendingApprovalByApprovalId('def456'),
  ).toMatchObject({
    sessionId: 'session-2',
  });

  const current = pendingApprovals.getPendingApproval('session-2');
  if (current) {
    await pendingApprovals.clearPendingApproval('session-2', {
      approvalId: current.approvalId,
      claimId: current.claimId,
    });
  }
});

test('cleanupExpiredPendingApprovals removes expired entries and disables buttons', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00Z'));

  const pendingApprovals = await import('../src/gateway/pending-approvals.js');
  const disableButtons = vi.fn().mockResolvedValue(undefined);

  await pendingApprovals.setPendingApproval('session-3', {
    approvalId: 'expire03',
    prompt: 'expired approval',
    createdAt: Date.now() - 120_000,
    expiresAt: Date.now() - 1,
    userId: 'user-1',
    disableButtons,
    disableTimeout: setTimeout(() => {}, 60_000),
  });

  await pendingApprovals.cleanupExpiredPendingApprovals();

  expect(disableButtons).toHaveBeenCalledTimes(1);
  expect(pendingApprovals.getPendingApproval('session-3')).toBeNull();
});

test('listPendingApprovals returns only unresolved, unexpired entries', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00Z'));

  const pendingApprovals = await import('../src/gateway/pending-approvals.js');

  await pendingApprovals.setPendingApproval('session-active', {
    approvalId: 'live-1',
    prompt: 'still pending',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    userId: 'user-1',
  });
  await pendingApprovals.setPendingApproval('session-resolved', {
    approvalId: 'done-1',
    prompt: 'already handled',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    userId: 'user-2',
  });
  await pendingApprovals.setPendingApproval('session-expired-list', {
    approvalId: 'expired-1',
    prompt: 'expired entry',
    createdAt: Date.now() - 120_000,
    expiresAt: Date.now() - 1,
    userId: 'user-3',
  });

  pendingApprovals.claimPendingApprovalByApprovalId({
    sessionId: 'session-resolved',
    approvalId: 'done-1',
    userId: 'user-2',
  });
  expect(pendingApprovals.listPendingApprovals()).toEqual([
    {
      sessionId: 'session-active',
      entry: expect.objectContaining({
        approvalId: 'live-1',
        userId: 'user-1',
      }),
    },
  ]);

  const active = pendingApprovals.getPendingApproval('session-active');
  if (active) {
    await pendingApprovals.clearPendingApproval('session-active', {
      approvalId: active.approvalId,
      claimId: active.claimId,
    });
  }
  const resolved = pendingApprovals.getPendingApproval('session-resolved');
  if (resolved) {
    await pendingApprovals.clearPendingApproval('session-resolved', {
      approvalId: resolved.approvalId,
      claimId: resolved.claimId,
    });
  }
});

test('claimPendingApprovalByApprovalId marks an approval handled after first claim', async () => {
  const pendingApprovals = await import('../src/gateway/pending-approvals.js');

  await pendingApprovals.setPendingApproval('session-4', {
    approvalId: 'claim44',
    prompt: 'claim me once',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    userId: 'user-1',
  });

  expect(
    pendingApprovals.claimPendingApprovalByApprovalId({
      approvalId: 'claim44',
      userId: 'user-1',
    }),
  ).toMatchObject({
    status: 'claimed',
    sessionId: 'session-4',
  });

  expect(
    pendingApprovals.claimPendingApprovalByApprovalId({
      approvalId: 'claim44',
      userId: 'user-1',
    }),
  ).toMatchObject({
    status: 'already_handled',
    sessionId: 'session-4',
  });

  const current = pendingApprovals.getPendingApproval('session-4');
  if (current) {
    await pendingApprovals.clearPendingApproval('session-4', {
      approvalId: current.approvalId,
      claimId: current.claimId,
    });
  }
});

test('claimPendingApprovalByApprovalId leaves approvals unresolved for wrong users', async () => {
  const pendingApprovals = await import('../src/gateway/pending-approvals.js');

  await pendingApprovals.setPendingApproval('session-5', {
    approvalId: 'claim55',
    prompt: 'claim me correctly',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    userId: 'owner-1',
  });

  expect(
    pendingApprovals.claimPendingApprovalByApprovalId({
      approvalId: 'claim55',
      userId: 'other-user',
    }),
  ).toMatchObject({
    status: 'unauthorized',
    sessionId: 'session-5',
  });

  expect(
    pendingApprovals.claimPendingApprovalByApprovalId({
      approvalId: 'claim55',
      userId: 'owner-1',
    }),
  ).toMatchObject({
    status: 'claimed',
    sessionId: 'session-5',
  });

  const current = pendingApprovals.getPendingApproval('session-5');
  if (current) {
    await pendingApprovals.clearPendingApproval('session-5', {
      approvalId: current.approvalId,
      claimId: current.claimId,
    });
  }
});

test('rollbackPendingApprovalClaim reopens a claimed approval for retry', async () => {
  const pendingApprovals = await import('../src/gateway/pending-approvals.js');

  await pendingApprovals.setPendingApproval('session-6', {
    approvalId: 'claim66',
    prompt: 'claim me then retry',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    userId: 'user-1',
  });

  expect(
    pendingApprovals.claimPendingApprovalByApprovalId({
      approvalId: 'claim66',
      userId: 'user-1',
    }),
  ).toMatchObject({
    status: 'claimed',
    sessionId: 'session-6',
  });

  expect(
    pendingApprovals.rollbackPendingApprovalClaim({
      sessionId: 'session-6',
      approvalId: 'claim66',
      claimId: pendingApprovals.getPendingApproval('session-6')!.claimId,
    }),
  ).toBe(true);

  expect(
    pendingApprovals.claimPendingApprovalByApprovalId({
      approvalId: 'claim66',
      userId: 'user-1',
    }),
  ).toMatchObject({
    status: 'claimed',
    sessionId: 'session-6',
  });

  const current = pendingApprovals.getPendingApproval('session-6');
  if (current) {
    await pendingApprovals.clearPendingApproval('session-6', {
      approvalId: current.approvalId,
      claimId: current.claimId,
    });
  }
});

test('pending approvals rehydrate from durable F4 state after module reload', async () => {
  const tmpDir = makeTempDir();
  try {
    process.env.HYBRIDCLAW_DATA_DIR = tmpDir;
    await cleanupGatewayRuntime();
    vi.resetModules();

    const pendingApprovals = await import(
      '../src/gateway/pending-approvals.js'
    );
    await pendingApprovals.setPendingApproval('session-durable', {
      approvalId: 'durable-1',
      prompt: 'durable approval',
      createdAt: Date.now(),
      expiresAt: Date.now() + 600_000,
      userId: 'user-1',
    });

    await cleanupGatewayRuntime();
    vi.resetModules();
    const reloadedPendingApprovals = await import(
      '../src/gateway/pending-approvals.js'
    );

    expect(
      reloadedPendingApprovals.getPendingApproval('session-durable'),
    ).toMatchObject({
      approvalId: 'durable-1',
      prompt: 'durable approval',
      userId: 'user-1',
    });

    const current =
      reloadedPendingApprovals.getPendingApproval('session-durable');
    if (current) {
      await reloadedPendingApprovals.clearPendingApproval('session-durable', {
        approvalId: current.approvalId,
        claimId: current.claimId,
      });
    }
  } finally {
    await cleanupGatewayRuntime();
  }
});
