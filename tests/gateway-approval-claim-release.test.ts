import { expect, test, vi } from 'vitest';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-approval-claim-release-',
  envVars: ['HYBRIDCLAW_DATA_DIR'],
});

const answer = { approvalId: 'approval-a', decision: 'yes' as const };
const request = {
  sessionId: 'session-a',
  channelId: 'tui',
  guildId: null,
  username: 'user-a',
  userId: 'user-a',
  content: 'yes approval-a',
  approval: answer,
};

async function storeWithPrompt(approvalId = 'approval-a') {
  const home = setupHome();
  process.env.HYBRIDCLAW_DATA_DIR = `${home}/data`;
  const store = await import('../src/gateway/pending-approvals.js');
  await store.setPendingApproval('session-a', {
    approvalId,
    prompt: 'Review this action.',
    createdAt: Date.now(),
    expiresAt: Number.MAX_SAFE_INTEGER,
    userId: 'user-a',
  });
  return store;
}

test.each([
  { claim: 'its own claim', supplied: false },
  { claim: 'a channel-supplied claim', supplied: true },
])(
  'a shutdown before dispatch releases $claim so the resend can claim',
  async ({ supplied }) => {
    const store = await storeWithPrompt();
    const inFlight = await import('../src/gateway/in-flight-turns.js');
    const { GATEWAY_RESTARTING_ERROR, handleGatewayMessage } = await import(
      '../src/gateway/gateway-chat-service.js'
    );
    const channelClaim = supplied
      ? store.claimPendingApprovalByApprovalId({
          approvalId: 'approval-a',
          userId: 'user-a',
        })
      : null;
    if (channelClaim && channelClaim.status !== 'claimed')
      throw new Error('missing claim');
    inFlight.markGatewayShuttingDown();
    try {
      const result = await handleGatewayMessage({
        ...request,
        ...(channelClaim ? { approvalClaim: channelClaim.claim } : {}),
      });
      expect(result.error).toBe(GATEWAY_RESTARTING_ERROR);
    } finally {
      inFlight.resetInFlightTurnsForTests();
    }
    expect(store.getPendingApproval('session-a')?.state).toBe('pending');
    vi.resetModules();
    const restarted = await import('../src/gateway/pending-approvals.js');
    expect(
      restarted.claimPendingApprovalByApprovalId({
        approvalId: 'approval-a',
        userId: 'user-a',
      }).status,
    ).toBe('claimed');
    // The first gateway-chat-service import transforms the whole turn pipeline.
  },
  60_000,
);

test.each([
  { when: 'before accepting', accept: false, state: 'pending' },
  { when: 'after accepting', accept: true, state: 'handed_off' },
])(
  'an execution that throws $when leaves the prompt $state',
  async ({ accept, state }) => {
    const store = await storeWithPrompt();
    const { coordinateGatewayApproval } = await import(
      '../src/gateway/approval-coordination.js'
    );
    const execute = vi.fn(async (_request, acceptClaim: () => void) => {
      if (accept) acceptClaim();
      throw new Error('worker unavailable');
    });
    await expect(coordinateGatewayApproval(execute)(request)).rejects.toThrow(
      'worker unavailable',
    );
    expect(store.getStoredPendingApproval('session-a')?.state).toBe(state);
  },
);

test('a superseded claim is not reopened when execution never accepts', async () => {
  const store = await storeWithPrompt();
  const { coordinateGatewayApproval } = await import(
    '../src/gateway/approval-coordination.js'
  );
  const execute = vi.fn(async () => {
    await store.setPendingApproval('session-a', {
      approvalId: 'approval-b',
      prompt: 'Review the replacement.',
      createdAt: Date.now(),
      expiresAt: Number.MAX_SAFE_INTEGER,
      userId: 'user-a',
    });
    return { status: 'error' as const, result: null, toolsUsed: [] };
  });
  await coordinateGatewayApproval(execute)(request);
  expect(store.getPendingApproval('session-a')).toMatchObject({
    approvalId: 'approval-b',
    state: 'pending',
  });
});

test.each([
  { failure: 'a network error', error: new TypeError('fetch failed') },
  {
    failure: 'a timeout',
    error: new DOMException('The operation timed out.', 'TimeoutError'),
  },
])(
  'a connector forward that fails with $failure releases the claim',
  async ({ error }) => {
    vi.doMock('../src/config/config.js', () => ({
      WEB_API_TOKEN: 'host-only-test-token',
      HYBRIDAI_BASE_URL: 'https://platform.example',
    }));
    vi.doMock('../src/memory/memory-service.js', () => ({
      memoryService: { getSessionById: () => null },
    }));
    vi.doMock('../src/auth/hybridai-auth.js', () => ({
      getHybridAIApiKey: () => 'test-key',
    }));
    const approvalId = 'cc-0123456789abcdef';
    const store = await storeWithPrompt(approvalId);
    const { forwardConnectorDecision } = await import(
      '../src/gateway/connector-approval.js'
    );
    const call = vi.fn().mockRejectedValueOnce(error);
    vi.stubGlobal('fetch', call);
    const connectorAnswer = { approvalId, decision: 'yes' as const };
    await expect(
      forwardConnectorDecision(connectorAnswer, 'session-a', 'user-a'),
    ).rejects.toThrow('could not be saved');
    expect(store.getPendingApproval('session-a')?.state).toBe('pending');
    call.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const claim = await forwardConnectorDecision(
      connectorAnswer,
      'session-a',
      'user-a',
    );
    expect(claim && store.isPendingApprovalClaim(claim)).toBe(true);
  },
);
