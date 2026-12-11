import { expect, test, vi } from 'vitest';
import { PluginManager } from '../src/plugins/plugin-manager.js';
import type { PluginToolDefinition } from '../src/plugins/plugin-types.js';
import brevo from '../plugins/brevo-email/src/index.js';

test('Brevo exposes the session mailbox and the gateway rejects a changed sender before dispatch', async () => {
  const manager = new PluginManager();
  vi.spyOn(manager, 'ensureInitialized').mockResolvedValue(undefined);
  const handler = vi.fn(() => 'accepted');
  let agent = 'writer';
  brevo.register({
    getCredential: () => 'test-key',
    config: {},
    pluginConfig: { domain: 'example.com', agentHandles: { writer: 'hy' } },
    resolveSessionAgentId: () => agent,
    registerTool: (tool: PluginToolDefinition) =>
      manager.registerTool('brevo-email', { ...tool, handler }),
    registerService: vi.fn(),
    registerCommand: vi.fn(),
    registerInboundWebhook: vi.fn(),
    logger: { info: vi.fn() },
  });
  const sessionId = 'test-session';
  const [tool] = manager.getToolDefinitions(sessionId);
  expect(tool).toMatchObject({
    name: 'send_email',
    emailSender: 'hy@example.com',
  });
  const request = {
    sessionId,
    toolName: tool.name,
    channelId: 'web',
    reviewedEmailSender: tool.emailSender,
    args: { from: tool.emailSender },
  };
  await expect(
    manager.executeTool({ ...request, reviewedEmailSender: undefined }),
  ).rejects.toThrow(/mailbox/);
  agent = 'support';
  await expect(manager.executeTool(request)).rejects.toThrow(/mailbox/);
  expect(handler).not.toHaveBeenCalled();
  agent = 'writer';
  await expect(manager.executeTool(request)).resolves.toBe('accepted');
  expect(handler).toHaveBeenCalledTimes(1);
});
