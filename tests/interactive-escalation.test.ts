import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

const originalDataDir = process.env.HYBRIDCLAW_DATA_DIR;
let tmpDir: string | null = null;

async function importInteractiveEscalation(options?: {
  agents?: unknown[];
  enqueueProactiveMessage?: ReturnType<typeof vi.fn>;
}) {
  tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'hybridclaw-interactive-escalation-'),
  );
  process.env.HYBRIDCLAW_DATA_DIR = tmpDir;
  vi.resetModules();
  vi.doMock('../src/audit/audit-events.js', () => ({
    makeAuditRunId: (prefix: string) => `${prefix}-run`,
    recordAuditEvent: vi.fn(),
  }));
  if (options?.agents) {
    vi.doMock('../src/agents/agent-registry.js', () => ({
      listAgents: () => options.agents,
    }));
  }
  if (options?.enqueueProactiveMessage) {
    vi.doMock('../src/memory/db.js', () => ({
      enqueueProactiveMessage: options.enqueueProactiveMessage,
    }));
  }
  return import('../src/gateway/interactive-escalation.js');
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('../src/audit/audit-events.js');
  vi.doUnmock('../src/agents/agent-registry.js');
  vi.doUnmock('../src/memory/db.js');
  if (tmpDir) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
  if (originalDataDir) {
    process.env.HYBRIDCLAW_DATA_DIR = originalDataDir;
  } else {
    delete process.env.HYBRIDCLAW_DATA_DIR;
  }
});

test('detectTwoFactorChallenge recognizes selector and page text signals', async () => {
  const escalation = await importInteractiveEscalation();

  expect(
    escalation.detectTwoFactorChallenge({
      title: 'Verification code required',
      text: 'Enter the code from your authenticator app.',
      selectors: [
        'input[autocomplete="one-time-code"]',
        'input[name*="otp" i]',
      ],
    }),
  ).toEqual({
    detected: true,
    modality: 'totp',
    signals: [
      'selector:input[autocomplete="one-time-code"]',
      'selector:input[name*="otp" i]',
      'totp text',
      'generic 2fa text',
    ],
    selectors: ['input[autocomplete="one-time-code"]', 'input[name*="otp" i]'],
    textPreview: 'Enter the code from your authenticator app.',
  });
});

test('parseOperatorReturnText handles code and approval replies', async () => {
  const escalation = await importInteractiveEscalation();

  expect(escalation.parseOperatorReturnText('123 456', ['code'])).toEqual({
    kind: 'code',
    value: '123456',
  });
  expect(
    escalation.parseOperatorReturnText('approved', ['approved', 'declined']),
  ).toEqual({ kind: 'approved' });
  expect(
    escalation.parseOperatorReturnText('deny: wrong account', ['declined']),
  ).toEqual({
    kind: 'declined',
    reason: 'wrong account',
  });
});

test('suspended sessions persist, rehydrate, and redact code responses', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-04-30T12:00:00Z'));
  const escalation = await importInteractiveEscalation();
  const revisions = await import('../src/config/runtime-config-revisions.js');

  const created = escalation.createSuspendedSession({
    sessionId: 'session-2fa',
    approvalId: 'approval-2fa',
    prompt: 'Enter the SMS verification code.',
    userId: 'operator-1',
    modality: 'sms',
    ttlMs: 600_000,
    frameSnapshot: {
      url: 'https://sap.example/login',
      title: 'Verify sign in',
      screenshotRef: 'artifact://shot-1',
    },
    artifacts: {
      screenshotBase64: Buffer.from('png-bytes').toString('base64'),
    },
    context: {
      host: 'sap.example',
      pageTitle: 'Verify sign in',
      screenshotRef: 'artifact://shot-1',
    },
  });

  expect(created.expectedReturnKinds).toEqual(['code', 'declined', 'timeout']);
  expect(created.frameSnapshot).toMatchObject({
    screenshotRef:
      'f4://interactive-escalation/session/session-2fa/screenshot.png.base64',
  });
  expect(created.context.screenshotRef).toBe(
    'f4://interactive-escalation/session/session-2fa/screenshot.png.base64',
  );
  expect(
    revisions.getRuntimeAssetRevisionState(
      'suspended_session',
      'interactive-escalation/session/session-2fa/screenshot.png.base64',
    )?.content,
  ).toBe(Buffer.from('png-bytes').toString('base64'));
  expect(escalation.listSuspendedSessions()).toHaveLength(1);

  vi.resetModules();
  const reloaded = await import('../src/gateway/interactive-escalation.js');
  expect(reloaded.getSuspendedSession('session-2fa')).toMatchObject({
    approvalId: 'approval-2fa',
    modality: 'sms',
    status: 'pending',
  });

  const resumed = reloaded.resumeWith('session-2fa', 'approval-2fa', {
    kind: 'code',
    value: '123456',
  });
  expect(resumed).toMatchObject({
    status: 'resumed',
    response: { kind: 'code', valueRedacted: true },
  });
  expect(JSON.stringify(resumed)).not.toContain('123456');
  expect(reloaded.peekOperatorReturn('session-2fa')).toEqual({
    kind: 'code',
    value: '123456',
  });
  expect(reloaded.consumeOperatorReturn('session-2fa')).toEqual({
    kind: 'code',
    value: '123456',
  });
  expect(reloaded.consumeOperatorReturn('session-2fa')).toBeNull();
});

test('suspended session artifacts are validated before persistence', async () => {
  const escalation = await importInteractiveEscalation();
  const baseInput = {
    sessionId: 'session-invalid-artifact',
    approvalId: 'approval-invalid-artifact',
    prompt: 'Enter the SMS verification code.',
    userId: 'operator-1',
    modality: 'sms' as const,
    ttlMs: 600_000,
    frameSnapshot: {
      url: 'https://sap.example/login',
    },
  };

  expect(() =>
    escalation.createSuspendedSession({
      ...baseInput,
      artifacts: {
        screenshotBase64: 'not base64',
      },
    }),
  ).toThrow(/valid base64/i);
});

test('resumeWith reports malformed suspended session records distinctly', async () => {
  const escalation = await importInteractiveEscalation();
  const revisions = await import('../src/config/runtime-config-revisions.js');

  revisions.syncRuntimeAssetRevisionState(
    'suspended_session',
    'interactive-escalation/session/session-malformed.json',
    {
      route: 'interactive-escalation.session',
      source: 'test',
    },
    {
      exists: true,
      content: '{"sessionId":"session-malformed"}',
    },
  );

  expect(escalation.getSuspendedSession('session-malformed')).toBeNull();
  expect(() =>
    escalation.resumeWith('session-malformed', 'approval-malformed', {
      kind: 'code',
      value: '123456',
    }),
  ).toThrow(/malformed/i);
});

test('operator return cache expires unconsumed responses', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-04-30T12:00:00Z'));
  const escalation = await importInteractiveEscalation();

  escalation.createSuspendedSession({
    sessionId: 'session-unconsumed',
    approvalId: 'approval-unconsumed',
    prompt: 'Enter the SMS verification code.',
    userId: 'operator-1',
    modality: 'sms',
    ttlMs: 600_000,
    frameSnapshot: {
      url: 'https://sap.example/login',
    },
  });

  escalation.resumeWith('session-unconsumed', 'approval-unconsumed', {
    kind: 'code',
    value: '654321',
  });
  vi.setSystemTime(new Date('2026-04-30T12:31:00Z'));

  expect(escalation.peekOperatorReturn('session-unconsumed')).toBeNull();
  expect(escalation.consumeOperatorReturn('session-unconsumed')).toBeNull();
});

test('emitInteractionNeededEvent records typed F14 payload with routing hints', async () => {
  const escalation = await importInteractiveEscalation();
  const session = escalation.createSuspendedSession({
    sessionId: 'session-push',
    approvalId: 'approval-push',
    prompt: 'Approve the sign-in push.',
    userId: 'operator-1',
    modality: 'push',
    frameSnapshot: { url: 'https://datev.example/login' },
    context: { host: 'datev.example' },
    escalationTarget: { channel: 'sms', recipient: 'operator-1' },
  });
  const recordAudit = vi.fn();

  escalation.emitInteractionNeededEvent({
    session,
    runId: 'run-1',
    recordAudit,
  });

  expect(recordAudit).toHaveBeenCalledWith({
    sessionId: 'session-push',
    runId: 'run-1',
    event: expect.objectContaining({
      type: 'browser.escalation_2fa',
      approvalId: 'approval-push',
      modality: 'push',
      routing: expect.objectContaining({
        preferredChannels: ['push', 'mobile_admin'],
        fallbackChannels: ['push', 'mobile_admin', 'sms', 'email'],
      }),
    }),
  });
  expect(recordAudit).toHaveBeenCalledWith({
    sessionId: 'session-push',
    runId: 'run-1',
    event: expect.objectContaining({
      type: 'escalation.interaction_needed',
      approvalId: 'approval-push',
      modality: 'push',
      expectedReturnKinds: ['approved', 'declined', 'timeout'],
      routing: expect.objectContaining({
        preferredChannels: ['push', 'mobile_admin'],
        fallbackChannels: ['push', 'mobile_admin', 'sms', 'email'],
      }),
    }),
  });
});

test('routing uses the existing mobile admin channel for interactive handoff', async () => {
  const escalation = await importInteractiveEscalation();

  expect(escalation.resolveInteractionRouting('totp')).toEqual({
    modality: 'totp',
    preferredChannels: ['mobile_admin', 'sms'],
    fallbackChannels: ['mobile_admin', 'sms', 'email'],
  });
});

test('expired sessions queue F10 manager timeout escalation when configured', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-04-30T12:00:00Z'));
  const enqueueProactiveMessage = vi.fn(() => ({ queued: 1, dropped: 0 }));
  const escalation = await importInteractiveEscalation({
    agents: [
      { id: 'worker', reportsTo: 'manager' },
      {
        id: 'manager',
        escalationTarget: { channel: 'tui', recipient: 'lead' },
      },
    ],
    enqueueProactiveMessage,
  });

  escalation.createSuspendedSession({
    sessionId: 'session-timeout',
    approvalId: 'approval-timeout',
    prompt: 'Approve the push challenge.',
    userId: 'operator-1',
    agentId: 'worker',
    modality: 'push',
    expiresAt: Date.now() + 60_000,
    frameSnapshot: { url: 'https://sap.example/login' },
    context: { host: 'sap.example' },
  });

  vi.setSystemTime(new Date('2026-04-30T12:01:01Z'));
  expect(escalation.listSuspendedSessions()).toEqual([]);
  expect(enqueueProactiveMessage).toHaveBeenCalledWith(
    'tui',
    expect.stringContaining('Timeout escalation: push handover'),
    'interactive-escalation:timeout',
    100,
  );
  expect(escalation.getSuspendedSession('session-timeout')).toMatchObject({
    status: 'expired',
    response: { kind: 'timeout' },
  });
});

test('resumeWith fails fast when a suspended session has expired', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-04-30T12:00:00Z'));
  const escalation = await importInteractiveEscalation();

  escalation.createSuspendedSession({
    sessionId: 'session-expired-resume',
    approvalId: 'approval-expired-resume',
    prompt: 'Enter the SMS verification code.',
    userId: 'operator-1',
    modality: 'sms',
    expiresAt: Date.now() + 60_000,
    frameSnapshot: { url: 'https://sap.example/login' },
    context: { host: 'sap.example' },
  });

  vi.setSystemTime(new Date('2026-04-30T12:01:01Z'));
  expect(() =>
    escalation.resumeWith('session-expired-resume', 'approval-expired-resume', {
      kind: 'code',
      value: '123456',
    }),
  ).toThrow('Suspended session has expired.');
  expect(
    escalation.getSuspendedSession('session-expired-resume'),
  ).toMatchObject({
    status: 'expired',
    response: { kind: 'timeout' },
  });
});

const handoverInput = (approvalId: string, modality: 'totp' | 'push') => ({
  sessionId: 'chat-1',
  approvalId,
  prompt: `Prompt for ${approvalId}`,
  userId: 'operator-1',
  modality,
  ttlMs: 600_000,
  frameSnapshot: { url: 'https://shop.example/login' },
});

test('a second prompt never overwrites a pending one in the same session', async () => {
  const escalation = await importInteractiveEscalation();
  const totp = escalation.createSuspendedSession(
    handoverInput('approval-totp', 'totp'),
  );

  // The same prompt raised again is the one on file.
  expect(
    escalation.createSuspendedSession(handoverInput('approval-totp', 'totp')),
  ).toMatchObject({ approvalId: 'approval-totp', createdAt: totp.createdAt });
  expect(() =>
    escalation.createSuspendedSession(handoverInput('approval-a2a', 'push')),
  ).toThrow(escalation.SuspendedSessionConflictError);
  expect(
    escalation.createSuspendedSessionIfFree(
      handoverInput('approval-a2a', 'push'),
    ),
  ).toBeNull();
  expect(escalation.getSuspendedSession('chat-1')).toMatchObject({
    approvalId: 'approval-totp',
    status: 'pending',
  });

  escalation.resumeWith('chat-1', 'approval-totp', {
    kind: 'code',
    value: '123456',
  });
  expect(escalation.consumeOperatorReturn('chat-1')).toEqual({
    kind: 'code',
    value: '123456',
  });
});

test('an answer to one prompt cannot resolve another', async () => {
  const escalation = await importInteractiveEscalation();
  escalation.createSuspendedSession(handoverInput('approval-totp', 'totp'));

  expect(() =>
    escalation.resumeWith('chat-1', 'approval-a2a', {
      kind: 'code',
      value: '123456',
    }),
  ).toThrow(escalation.SuspendedSessionConflictError);
  expect(() =>
    escalation.resumeWithText('chat-1', 'approval-a2a', '123456'),
  ).toThrow(escalation.SuspendedSessionConflictError);
  expect(escalation.getSuspendedSession('chat-1')?.status).toBe('pending');
  expect(escalation.peekOperatorReturn('chat-1')).toBeNull();
});

test('a new prompt does not inherit the previous prompt’s unconsumed answer', async () => {
  const escalation = await importInteractiveEscalation();
  escalation.createSuspendedSession(handoverInput('approval-first', 'totp'));
  escalation.resumeWith('chat-1', 'approval-first', {
    kind: 'code',
    value: '111111',
  });

  const second = escalation.createSuspendedSession(
    handoverInput('approval-second', 'totp'),
  );
  expect(second).toMatchObject({
    approvalId: 'approval-second',
    status: 'pending',
  });
  expect(escalation.peekOperatorReturn('chat-1')).toBeNull();
  // The resolved first prompt can't be answered again into the second.
  expect(() =>
    escalation.resumeWith('chat-1', 'approval-first', {
      kind: 'code',
      value: '111111',
    }),
  ).toThrow(escalation.SuspendedSessionConflictError);
});

test('an expired pending prompt frees its session for the next one', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-04-30T12:00:00Z'));
  const escalation = await importInteractiveEscalation();
  escalation.createSuspendedSession({
    ...handoverInput('approval-old', 'totp'),
    ttlMs: 60_000,
  });
  vi.setSystemTime(new Date('2026-04-30T12:01:01Z'));

  expect(
    escalation.createSuspendedSession(handoverInput('approval-new', 'push')),
  ).toMatchObject({ approvalId: 'approval-new', status: 'pending' });
});
