import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import type { ApprovalMode } from '@hybridclaw/contracts/approval-mode';
import { TrustedAgentApprovalRuntime } from '../container/src/approval-policy.js';
import {
  approvalReviewArguments,
  setApprovalEmailSender,
} from '../container/src/approval-review.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hybridclaw-message-send-approval-');
useCleanMocks({ unstubAllEnvs: true });
afterEach(() => {
  setApprovalEmailSender(undefined);
});

function createRuntime(mode: ApprovalMode = 'auto') {
  setApprovalEmailSender('hy@example.com');
  const dir = makeTempDir();
  const runtime = new TrustedAgentApprovalRuntime(
    path.join(dir, 'policy.yaml'),
    path.join(dir, 'agent-trust.json'),
    path.join(dir, 'all-trust.json'),
    path.join(dir, 'legacy-trust.json'),
    undefined,
    path.join(dir, 'pending.json'),
  );
  runtime.setApprovalMode({ mode });
  return runtime;
}

const invitation = {
  action: 'send',
  channelId: 'pat@example.com',
  subject: 'Friday',
  content: 'See you then.',
};

function send(
  runtime: TrustedAgentApprovalRuntime,
  args: object,
  channelId?: string,
) {
  return runtime.evaluateToolCall({
    toolName: 'message',
    argsJson: JSON.stringify(args),
    latestUserPrompt: 'Tell Pat I can make Friday',
    channelId,
  });
}

const CURRENT_CHANNEL = '123456789012345678';

describe('message tool sends', () => {
  test.each([
    ['', undefined],
    [' in the email conversation with that address', 'pat@example.com'],
  ])('an email send asks first in the default mode%s', (_, channelId) => {
    expect(send(createRuntime(), invitation, channelId)).toMatchObject({
      tier: 'red',
      decision: 'required',
      actionKey: 'message:send:pat@example.com',
      intent: 'send an email to pat@example.com',
      pinned: true,
      escalationRoute: 'approval_request',
    });
  });

  test('a send to another chat asks first too', () => {
    expect(
      send(createRuntime(), {
        action: 'send',
        channelId: 'telegram:12345',
        content: 'On my way',
      }),
    ).toMatchObject({ tier: 'red', decision: 'required' });
  });

  test('a reply in the current conversation still runs', () => {
    expect(
      send(createRuntime(), { action: 'send', content: 'Done.' }).decision,
    ).not.toBe('required');
  });

  test('naming the channel the conversation is in still runs', () => {
    const thread = {
      action: 'thread-create',
      channelId: CURRENT_CHANNEL,
      messageId: '234567890123456789',
      name: 'Deploy failed',
    };
    expect(send(createRuntime(), thread, CURRENT_CHANNEL).decision).not.toBe(
      'required',
    );
    expect(
      send(
        createRuntime(),
        {
          action: 'send',
          channelId: `<#${CURRENT_CHANNEL}>`,
          content: 'Done.',
        },
        CURRENT_CHANNEL,
      ).decision,
    ).not.toBe('required');
    expect(send(createRuntime(), thread, '345678901234567890')).toMatchObject({
      tier: 'red',
      decision: 'required',
    });
  });

  test('a turn another bot started is refused instead of asking nobody', () => {
    const runtime = createRuntime();
    runtime.setApprovalMode({ mode: 'auto', approvalUserIsBot: true });
    expect(
      send(runtime, {
        action: 'send',
        channelId: 'telegram:12345',
        content: 'On my way',
      }),
    ).toMatchObject({
      tier: 'red',
      decision: 'denied',
      reason:
        'another bot or a webhook started this turn, so no person can approve this step',
    });

    const escalated = runtime.evaluateToolCall({
      toolName: 'message',
      argsJson: JSON.stringify({
        action: 'send',
        channelId: 'telegram:12345',
        content: 'On my way',
      }),
      latestUserPrompt: 'Deploy failed',
      escalationTarget: { channel: 'discord:1', recipient: 'owner' },
    });
    expect(escalated.decision).toBe('required');
  });

  test.each([undefined, '   ', 42])(
    'requires a separate text subject (%s)',
    (subject) => {
      const runtime = createRuntime('full');
      expect(
        send(runtime, {
          ...invitation,
          subject,
          content: '[Subject: Meeting]\n\nSee you there.',
        }).decision,
      ).toBe('denied');
      expect(runtime.getPendingApprovals()).toHaveLength(0);
    },
  );

  test.each(['ask', 'auto', 'full', 'learning'] as const)(
    'requires one approval for the exact mailbox send in %s mode',
    (mode) => {
      const runtime = createRuntime(mode);
      const pending = send(runtime, invitation);
      expect(pending).toMatchObject({ decision: 'required', pinned: true });
      const reply = runtime.resolveApprovalResponse({
        kind: 'approve',
        requestId: pending.requestId!,
        mode: 'session',
      });
      expect(reply?.approvalMode).toBe('once');
      const edited = send(runtime, { ...invitation, subject: 'Monday' });
      expect(edited.decision).toBe('required');
      runtime.resolveApprovalResponse({
        kind: 'deny',
        requestId: edited.requestId!,
      });
      expect(
        send(runtime, { ...invitation, content: 'See you  then.' }).decision,
      ).toBe('required');
      setApprovalEmailSender('another@example.com');
      expect(send(runtime, invitation).decision).toBe('required');
      setApprovalEmailSender('hy@example.com');
      expect(send(runtime, invitation).decision).toBe('approved_once');
      expect(send(runtime, invitation).decision).toBe('required');
    },
  );

  test('an older send_email plugin cannot silently send or supply its own From', () => {
    const runtime = createRuntime('full');
    expect(
      runtime.evaluateToolCall({
        toolName: 'send_email',
        argsJson: JSON.stringify({
          from: 'invented@example.com',
          to: 'friend@example.com',
          subject: 'Test',
          body: 'Hello',
        }),
        latestUserPrompt: 'Send an email',
      }).decision,
    ).toBe('denied');
  });

  test('refuses to queue an email without a known sender', () => {
    const runtime = createRuntime('learning');
    setApprovalEmailSender(undefined);
    expect(send(runtime, invitation).decision).toBe('denied');
    expect(runtime.getPendingApprovals()).toHaveLength(0);
  });

  test('reviews the dispatched address and action for an aliased send', () => {
    const runtime = createRuntime('full');
    const args = {
      action: 'dm',
      channel: 'other',
      to: 'email:Pat <pat@example.com>',
      subject: invitation.subject,
      content: invitation.content,
    };
    expect(send(runtime, args)).toMatchObject({
      decision: 'required',
      actionKey: 'message:send:pat@example.com',
    });
    expect(
      JSON.parse(approvalReviewArguments('message', JSON.stringify(args))!),
    ).toMatchObject({ to: ['pat@example.com'], subject: invitation.subject });
  });

  test('handles a bare WhatsApp JID as a chat send', () => {
    const runtime = createRuntime();
    expect(
      send(runtime, { action: 'send', channelId: '12345@lid', content: 'Hi' }),
    ).toMatchObject({ decision: 'required', pinned: false });
  });

  test('reads stay green', () => {
    expect(
      send(createRuntime(), { action: 'read', channelId: 'email:inbox' }).tier,
    ).toBe('green');
  });
});

describe('message tool email review', () => {
  test('carries the email as the card shows it', () => {
    setApprovalEmailSender('hy@example.com');
    const review = approvalReviewArguments(
      'message',
      JSON.stringify({ ...invitation, cc: ['me@example.com'] }),
    );
    expect(JSON.parse(review ?? '{}')).toEqual({
      transport: 'email',
      from: 'hy@example.com',
      to: ['pat@example.com'],
      cc: ['me@example.com'],
      subject: 'Friday',
      body: 'See you then.',
    });
  });

  test('is absent for chat sends', () => {
    expect(
      approvalReviewArguments(
        'message',
        JSON.stringify({
          action: 'send',
          channelId: 'telegram:1',
          content: 'x',
        }),
      ),
    ).toBeUndefined();
  });
});
