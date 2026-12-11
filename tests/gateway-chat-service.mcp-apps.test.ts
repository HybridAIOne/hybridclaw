import { expect, test, vi } from 'vitest';

import type { ContainerOutput } from '../src/types/container.js';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { runAgentMock } = vi.hoisted(() => ({
  runAgentMock: vi.fn(),
}));

vi.mock('../src/agent/agent.js', () => ({
  runAgent: runAgentMock,
}));

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-mcp-apps-',
  cleanup: () => {
    runAgentMock.mockReset();
  },
});

const SUCCESS: ContainerOutput = {
  status: 'success',
  result: 'Done.',
  toolsUsed: [],
  toolExecutions: [],
};

test('only a turn of a client that draws views asks the agent for app artifacts', async () => {
  setupHome();
  const { initDatabase } = await import('../src/memory/db.js');
  initDatabase({ quiet: true });
  runAgentMock.mockResolvedValue(SUCCESS);
  const { handleGatewayMessage } = await import(
    '../src/gateway/gateway-chat-service.js'
  );
  const request = {
    guildId: null,
    channelId: 'web',
    userId: 'user_a',
    username: 'web',
    model: 'openai-codex/gpt-5-codex',
    chatbotId: '',
    content: 'How warm is it in Berlin?',
  };

  await handleGatewayMessage({
    ...request,
    sessionId: 'web:views',
    mcpApps: true,
  });
  await handleGatewayMessage({ ...request, sessionId: 'web:plain' });

  expect(runAgentMock.mock.calls[0]?.[0].mcpApps).toBe(true);
  expect(runAgentMock.mock.calls[1]?.[0].mcpApps).toBeUndefined();
});
