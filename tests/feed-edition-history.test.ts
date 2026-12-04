import { recentFeedStories } from '@hybridclaw/shared/app-data-chat';
import { expect, test, vi } from 'vitest';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { runAgent } = vi.hoisted(() => ({ runAgent: vi.fn() }));
vi.mock('../src/agent/agent.js', () => ({ runAgent }));
const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hy-feed-history-',
  cleanup: () => {
    runAgent.mockReset();
  },
});
const feed = 'feed-00000000-0000-4000-8000-000000000001';
const story = (title: string) => ({
  title,
  summary: 'A short summary',
  body: 'Private full article text',
  topic: 'Books',
});

test('only readable stories contribute compact, unique coverage in publication order', () => {
  const content = [
    '[]',
    '{broken',
    JSON.stringify([null, { title: 'Draft' }]),
    JSON.stringify([
      story('Recent'),
      story('Second'),
      story('Third'),
      story('Beyond the reader limit'),
    ]),
    JSON.stringify([
      story('RECENT'),
      { ...story('Oversize'), body: 'x'.repeat(8001) },
    ]),
  ];
  const history = recentFeedStories(content.map((text) => ({ content: text })));
  expect(history).toEqual(
    ['Recent', 'Second', 'Third'].map((title) => ({
      title,
      summary: 'A short summary',
      topic: 'Books',
    })),
  );
});

test('a scheduled edition sees saved scheduled and manual stories only for its feed, owner, agent and scope', async () => {
  setupHome();
  const db = await import('../src/memory/db.js');
  const { memoryService } = await import('../src/memory/memory-service.js');
  const { renderFeedHistory } = await import(
    '../src/memory/agent-main-session.js'
  );
  const { createJob } = await import('../src/memory/jobs.js');
  const { runIsolatedScheduledTask } = await import(
    '../src/scheduler/scheduled-task-runner.js'
  );
  const { deliverWebScheduledMessage } = await import(
    '../src/gateway/web-scheduled-delivery.js'
  );
  db.initDatabase({ quiet: true });
  const session = db.getOrCreateSession(feed, null, 'web', 'main');
  const manual = db.getOrCreateSession(feed + '-now', null, 'web', 'main');
  const writeManual = (key: string, userId: string, title: string) =>
    memoryService.storeTurn({
      sessionId: key,
      user: { userId, username: null, content: 'Write a story.' },
      assistant: { agentId: 'main', content: JSON.stringify([story(title)]) },
    });
  writeManual(manual.id, 'user_a', 'Manual edition');
  writeManual(manual.id, 'user_b', 'Another reader');
  const other = db.getOrCreateSession(
    feed.replace(/1$/, '2') + '-now',
    null,
    'web',
    'main',
  );
  writeManual(other.id, 'user_a', 'Separate feed');
  // An assistant row with no delivery receipt must not count as a saved scheduled story.
  writeManual(session.id, 'scheduler', 'Unconfirmed draft');
  const prompt = '[Hy app: Daily] Prepare the edition.';
  const taskId = createJob({
    kind: 'scheduled_task',
    sessionId: session.id,
    channelId: 'web',
    cronExpr: '0 7 * * *',
    prompt,
    ownerUserId: 'user_a',
  });
  runAgent.mockResolvedValue({
    status: 'success',
    result: JSON.stringify([story('Scheduled edition')]),
  });
  const onError = vi.fn();
  await runIsolatedScheduledTask({
    taskId,
    prompt,
    channelId: 'web',
    chatbotId: 'test',
    model: 'gpt-4o-mini',
    agentId: 'main',
    sessionId: session.id,
    taskOwner: { userId: 'user_a', sessionId: session.id },
    onError,
    onResult: (result) => {
      deliverWebScheduledMessage(
        session.id,
        result.text,
        `schedule:${taskId}`,
        result.artifacts,
        result.storedMessage,
        result.workId,
      );
    },
  });
  expect(onError).not.toHaveBeenCalled();
  expect(runAgent.mock.calls[0][0].blockedTools).toEqual(
    expect.arrayContaining(['edit', 'write', 'delete']),
  );
  const { feedEditionInput } = await import('../src/agent/conversation.js');
  const normal = feedEditionInput(
    { ...manual, session_key: 'ordinary-chat' },
    'main',
    'user_a',
    ['cron'],
  );
  expect(normal).toEqual({ blockedTools: ['cron'], feedHistory: undefined });
  const foreground = feedEditionInput(manual, 'main', 'user_a', ['cron']);
  expect(foreground.blockedTools).toEqual(
    expect.arrayContaining(['cron', 'edit', 'write', 'delete']),
  );
  expect(foreground.feedHistory).toContain('Scheduled edition');
  const context = runAgent.mock.calls[0][0].messages
    .map((message: { content: string }) => message.content)
    .join('\n');
  expect(context).toContain('Manual edition');
  for (const hidden of [
    'Scheduled edition',
    'Separate feed',
    'Another reader',
    'Unconfirmed draft',
    story('').body,
  ])
    expect(context).not.toContain(hidden);
  const reset = db.createFreshSessionInstance(feed).session;
  expect(renderFeedHistory(reset, 'user_a')).toBe(
    renderFeedHistory(manual, 'user_a'),
  );
  expect(renderFeedHistory(manual, 'user_a')).toContain('Scheduled edition');
  expect(renderFeedHistory(manual, 'user_b')).not.toContain(
    'Scheduled edition',
  );
  expect(renderFeedHistory(manual, null)).not.toContain('Manual edition');
  expect(
    renderFeedHistory({ ...session, session_key: feed + '-ideas' }, 'user_a'),
  ).toBeUndefined();
  for (const isolated of [
    { ...session, scope: 'different' },
    { ...session, agent_id: 'other' },
  ])
    expect(renderFeedHistory(isolated, 'user_a')).not.toContain(
      'Manual edition',
    );
});
