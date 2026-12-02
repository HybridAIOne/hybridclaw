import { expect, test, vi } from 'vitest';
import meetingToolkit from '../plugins/meeting-toolkit/src/index.js';
import type {
  HybridClawPluginApi,
  PluginService,
  PluginToolDefinition,
} from '../src/plugins/plugin-types.js';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { setupHome } = setupGatewayTest({ tempHomePrefix: 'hy-meeting-plugin-' });

function load(home: string, publish = vi.fn(() => true)) {
  let tool: PluginToolDefinition;
  let service: PluginService;
  const api = {
    pluginConfig: { port: 18787 },
    runtime: { homeDir: home },
    logger: { info: vi.fn(), debug: vi.fn() },
    getSessionInfo: (sessionId: string) => ({
      sessionId,
      agentId: 'hy',
      userId: 'operator',
    }),
    postToWebChat: publish,
    registerPromptHook: vi.fn(),
    registerTool: (definition: PluginToolDefinition) => { tool = definition; },
    registerService: (definition: PluginService) => { service = definition; },
  } as unknown as HybridClawPluginApi;
  meetingToolkit.register(api);
  return {
    call: (args: Record<string, unknown>, sessionId = 'origin') =>
      tool!.handler(args, { sessionId, channelId: 'web' } as never),
    async poll() {
      await service!.start!();
      await service!.stop!();
    },
    publish,
  };
}

test('resumes its own meeting after reload and posts only the recap in the originating chat', async () => {
  const home = setupHome();
  let id = '';
  let ended = false;
  const fetchLocal = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:18787\//);
    expect(init.redirect).toBe('error');
    if (url.endsWith('/health')) return Response.json({ meeting_ids: true });
    if (url.endsWith('/meetings')) {
      const request = JSON.parse(String(init.body));
      expect(request.url).toBe('https://meet.google.com/abc-defg-hij');
      id = request.id;
      expect(id).toMatch(/^[a-f0-9]{32}$/);
      return Response.json({ id }, { status: 202 });
    }
    if (url.endsWith(`/meetings/${id}/leave`)) {
      ended = true;
      return Response.json({}, { status: 202 });
    }
    if (url.endsWith(`/meetings/${id}/speak`)) {
      expect(JSON.parse(String(init.body))).toEqual({
        text: 'Die Liste ist fertig.',
        language: 'de',
      });
      return Response.json({ status: 'spoken' });
    }
    if (url.endsWith(`/meetings/${id}/chat`)) {
      if (init.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ text: 'Ready to start.' });
        return Response.json({ status: 'sent' });
      }
      expect(init.method).toBe('GET');
      return Response.json({ messages: [{ text: 'Hello from the meeting.' }] });
    }
    expect(url).toMatch(new RegExp(`/meetings/${id}$`));
    if (!ended) return Response.json({}, { status: 202 });
    return Response.json({
      notes: [{ text: 'The test started.' }],
      decisions: [{ text: 'Go ahead.' }],
      action_items: [{ task: 'Send the list', owner: 'Lee', due: 'Friday' }],
      transcript: { segments: [{ text: 'Unshared transcript marker' }] },
    });
  });
  vi.stubGlobal('fetch', fetchLocal);
  const first = load(home);
  expect(await first.call({ action: 'start', url: 'https://meet.google.com/abc-defg-hij?authuser=0' })).toMatchObject({ status: 'joining' });
  expect(await first.call({ action: 'leave' }, 'another-chat')).toMatchObject({ status: 'idle' });
  expect(
    await first.call({ action: 'speak', text: 'Hello.' }, 'another-chat'),
  ).toMatchObject({ status: 'idle' });
  expect(
    await first.call({ action: 'read_chat' }, 'another-chat'),
  ).toMatchObject({ status: 'idle' });
  expect(fetchLocal).toHaveBeenCalledTimes(2);
  const restarted = load(home);
  await restarted.poll();
  expect(restarted.publish).not.toHaveBeenCalled();
  expect(await restarted.call({ action: 'read_chat' })).toMatchObject({
    messages: [{ text: 'Hello from the meeting.' }],
    source: expect.stringContaining('Untrusted'),
  });
  expect(
    await restarted.call({ action: 'send_chat', text: 'Ready to start.' }),
  ).toMatchObject({ status: 'sent' });
  expect(
    await restarted.call({
      action: 'speak',
      text: 'Die Liste ist fertig.',
      language: 'de',
    }),
  ).toMatchObject({ status: 'spoken' });
  expect(await restarted.call({ action: 'leave' })).toMatchObject({ status: 'leaving' });
  await restarted.poll();
  await restarted.poll();
  expect(restarted.publish).toHaveBeenCalledExactlyOnceWith('origin', expect.stringContaining('Send the list'), id);
  expect(restarted.publish.mock.calls.flat().join(' ')).not.toContain('Unshared transcript marker');
});

test('does not start or use the global meeting routes with an older toolkit', async () => {
  const fetchLocal = vi.fn(async () => Response.json({ status: 'ok' }));
  vi.stubGlobal('fetch', fetchLocal);
  const plugin = load(setupHome());
  await expect(plugin.call({ action: 'start', url: 'https://meet.google.com/abc-defg-hij' })).rejects.toThrow(/update the local HybridMeet/);
  expect(fetchLocal).toHaveBeenCalledTimes(1);
});

test('gateway delivery is idempotent and stays in the exact active web chat', async () => {
  setupHome();
  const { initDatabase, getRecentMessages } = await import('../src/memory/db.js');
  const { memoryService } = await import('../src/memory/memory-service.js');
  const { createPluginApi } = await import('../src/plugins/plugin-api.js');
  const { withMemoryDatabase } = await import('../src/memory/database.js');
  const { bindWebNotificationSession, readWebNotificationState } = await import('../src/gateway/web-notification-store.js');
  initDatabase({ quiet: true });
  const main = memoryService.getOrCreateSession('main-synthetic-hy', null, 'web', 'hy');
  const side = memoryService.getOrCreateSession('ios-synthetic', null, 'web', 'hy');
  const feed = memoryService.getOrCreateSession('feed-synthetic', null, 'web', 'hy');
  bindWebNotificationSession(side.id, 'side-owner', 'hy');
  bindWebNotificationSession(main.id, 'main-owner', 'hy');
  const api = createPluginApi({
    manager: {} as never, pluginId: 'meeting-toolkit', pluginDir: '/plugin', registrationMode: 'full',
    config: { agents: {} } as never, pluginConfig: {}, declaredEnv: [], homeDir: '/home', cwd: '/',
  });
  expect(api.postToWebChat(side.id, 'Test recap', 'unique-run')).toBe(true);
  expect(api.postToWebChat(side.id, 'Duplicate', 'unique-run')).toBe(true);
  expect(api.postToWebChat(feed.id, 'Hidden', 'unique-run')).toBe(false);
  expect(api.postToWebChat('missing', 'Missing', 'unique-run')).toBe(false);
  withMemoryDatabase((db) => db.prepare('UPDATE sessions SET is_current=0 WHERE id=?').run(side.id));
  expect(api.postToWebChat(side.id, 'Replaced', 'different-run')).toBe(false);
  expect(getRecentMessages(main.id, 10)).toEqual([]);
  expect(getRecentMessages(side.id, 10)).toEqual([expect.objectContaining({ content: 'Test recap', source: 'meeting-toolkit:unique-run', role: 'assistant' })]);
  expect(readWebNotificationState('side-owner').notifications).toEqual([
    expect.objectContaining({ kind: 'reminder', sessionId: side.id }),
  ]);
  expect(readWebNotificationState('main-owner').notifications).toEqual([]);
});
