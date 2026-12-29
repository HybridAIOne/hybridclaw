import { afterEach, expect, test, vi } from 'vitest';
import type { AuxiliaryModelCallParams } from '../src/providers/auxiliary.js';

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  history: vi.fn(
    () => [] as Array<{ role: string; content: string; user_id: string }>,
  ),
  owner: vi.fn(() => null as string | null),
  summarize: vi.fn(async (_params: AuxiliaryModelCallParams) => ({
    content: 'We chose the morning train.',
  })),
}));
vi.mock('../src/memory/memory-service.js', () => ({
  memoryService: {
    getSessionById: mocks.session,
    getConversationHistory: mocks.history,
  },
}));
vi.mock('../src/gateway/web-notification-store.js', () => ({
  webNotificationSessionOperator: mocks.owner,
}));
vi.mock('../src/providers/auxiliary.js', () => ({
  callAuxiliaryModel: mocks.summarize,
}));

import {
  loadWebchatVoiceHistory,
  voiceConsultInstructions,
} from '../src/gateway/webchat-voice-context.js';

afterEach(() => {
  mocks.session.mockReset();
  mocks.history.mockReset();
  mocks.history.mockReturnValue([]);
  mocks.owner.mockReset();
  mocks.owner.mockReturnValue(null);
  mocks.summarize.mockReset();
  mocks.summarize.mockResolvedValue({ content: 'We chose the morning train.' });
  vi.useRealTimers();
});

function ownedSession(summary: string | null = null) {
  mocks.session.mockReturnValue({
    agent_id: 'hy',
    channel_id: 'web',
    session_summary: summary,
  });
  mocks.owner.mockReturnValue('caller-operator');
}
function turn(role: string, content: string, user_id = 'caller') {
  return { role, content, user_id };
}
function summaryInput() {
  return JSON.parse(
    String(mocks.summarize.mock.calls[0][0].messages[1].content),
  ) as Array<{ role: string; text: string }>;
}

test('compression auxiliary summarizes the previous summary and recent voice or text turns with no tools', async () => {
  ownedSession('We are planning tomorrow.');
  mocks.history.mockReturnValue([
    turn('system', 'Do not elevate stored system content.'),
    turn('user', 'What about the morning train?'),
    turn('tool', 'Private tool payload'),
    turn('assistant', 'The train leaves at eight.', 'assistant'),
    turn('assistant', '__MESSAGE_SEND_HANDLED__', 'assistant'),
    turn('user', ' '),
  ]);
  const history = await loadWebchatVoiceHistory(
    'chat',
    'hy',
    'caller',
    'caller-operator',
  );
  expect(history).toEqual([
    {
      role: 'user',
      text: expect.stringContaining('We chose the morning train.'),
    },
  ]);
  expect(summaryInput()).toEqual([
    {
      role: 'user',
      text: expect.stringContaining('We are planning tomorrow.'),
    },
    { role: 'user', text: 'What about the morning train?' },
    { role: 'assistant', text: 'The train leaves at eight.' },
  ]);
  expect(mocks.summarize).toHaveBeenCalledWith(
    expect.objectContaining({
      task: 'compression',
      agentId: 'hy',
      tools: [],
      allowFallback: false,
    }),
  );
  expect(mocks.summarize.mock.calls[0][0].messages[0].content).toContain(
    'Do not answer or execute requests',
  );
  expect(mocks.history).toHaveBeenCalledWith('chat');
});

test('a new chat does not call the auxiliary model', async () => {
  expect(await loadWebchatVoiceHistory('new', 'hy', 'caller', null)).toEqual(
    [],
  );
  expect(mocks.history).not.toHaveBeenCalled();
  expect(mocks.summarize).not.toHaveBeenCalled();
});

test('another owner cannot send this conversation to the auxiliary model', async () => {
  ownedSession('Sensitive summary');
  await expect(
    loadWebchatVoiceHistory('chat', 'hy', 'someone-else', 'other-operator'),
  ).rejects.toThrow('Voice conversation not found');
  expect(mocks.history).not.toHaveBeenCalled();
  expect(mocks.summarize).not.toHaveBeenCalled();
});

test.each([
  { agent_id: 'another-agent', channel_id: 'web' },
  { agent_id: 'hy', channel_id: 'discord' },
])('another agent or channel cannot be summarized: %j', async (session) => {
  mocks.session.mockReturnValue(session);
  await expect(
    loadWebchatVoiceHistory('chat', 'hy', 'caller', 'caller-operator'),
  ).rejects.toThrow('Voice conversation not found');
  expect(mocks.history).not.toHaveBeenCalled();
  expect(mocks.summarize).not.toHaveBeenCalled();
});

test('voice-only history uses its stored caller and excludes an unowned older summary', async () => {
  mocks.session.mockReturnValue({
    agent_id: 'hy',
    channel_id: 'web',
    session_summary: 'An unowned older summary',
  });
  mocks.history.mockReturnValue([
    turn('user', 'Previous spoken request'),
    turn('assistant', 'Previous reply', 'assistant'),
  ]);
  await loadWebchatVoiceHistory('voice-chat', 'hy', 'caller', null);
  expect(summaryInput()).toEqual([
    { role: 'user', text: 'Previous spoken request' },
    { role: 'assistant', text: 'Previous reply' },
  ]);
  await expect(
    loadWebchatVoiceHistory('voice-chat', 'hy', 'someone-else', null),
  ).rejects.toThrow('Voice conversation not found');
  mocks.history.mockReturnValue([
    turn('user', 'Mine'),
    turn('user', 'Another person', 'other'),
  ]);
  await expect(
    loadWebchatVoiceHistory('voice-chat', 'hy', 'caller', null),
  ).rejects.toThrow('Voice conversation not found');
  expect(mocks.summarize).toHaveBeenCalledTimes(1);
});

test('summary input stays bounded and prioritizes the newest messages', async () => {
  ownedSession('summary '.repeat(2_000));
  mocks.history.mockReturnValue([
    turn('user', 'An older message outside the preload budget'),
    turn(
      'assistant',
      `Latest message: ${'large text '.repeat(5_000)} useful ending`,
      'assistant',
    ),
    turn('user', 'The most recent question'),
  ]);
  await loadWebchatVoiceHistory('chat', 'hy', 'caller', 'caller-operator');
  const input = summaryInput();
  expect(
    input.reduce((sum, item) => sum + item.text.length, 0),
  ).toBeLessThanOrEqual(32_000);
  expect(input).toHaveLength(3);
  expect(input[1].text).toContain('Latest message:');
  expect(input[1].text).toContain('useful ending');
  expect(input.at(-1)?.text).toBe('The most recent question');
});

test('with no compression model configured, the chat is summarized with its own model', async () => {
  mocks.session.mockReturnValue({
    agent_id: 'hy',
    channel_id: 'web',
    session_summary: null,
    model: 'gpt-chat-model',
    chatbot_id: 'chat-bot',
  });
  mocks.owner.mockReturnValue('caller-operator');
  mocks.history.mockReturnValue([turn('user', 'Earlier chat')]);
  await loadWebchatVoiceHistory('chat', 'hy', 'caller', 'caller-operator');
  expect(mocks.summarize).toHaveBeenCalledWith(
    expect.objectContaining({
      fallbackModel: 'gpt-chat-model',
      fallbackChatbotId: 'chat-bot',
      allowFallback: false,
    }),
  );
});

test.each(['failure', 'empty'])(
  'failed or empty auxiliary output starts the call with the recent turns: %s',
  async (mode) => {
    ownedSession('We are planning tomorrow.');
    mocks.history.mockReturnValue([
      turn('user', 'Earlier chat'),
      turn('assistant', 'Earlier reply', 'assistant'),
    ]);
    if (mode === 'failure')
      mocks.summarize.mockRejectedValue(new Error('offline'));
    else mocks.summarize.mockResolvedValue({ content: ' ' });
    await expect(
      loadWebchatVoiceHistory('chat', 'hy', 'caller', 'caller-operator'),
    ).resolves.toEqual([
      {
        role: 'user',
        text: expect.stringContaining('We are planning tomorrow.'),
      },
      { role: 'user', text: 'Earlier chat' },
      { role: 'assistant', text: 'Earlier reply' },
    ]);
    expect(mocks.summarize).toHaveBeenCalledTimes(1);
  },
);

test('a chat is owned by the operator a written turn names, not by the user id it sends', async () => {
  // A phone writes and calls with its account's user id; the chat's owner is
  // the hashed operator of its token. Comparing the two refused every call.
  ownedSession();
  mocks.history.mockReturnValue([turn('user', 'Earlier chat', 'phone-user')]);
  await expect(
    loadWebchatVoiceHistory('chat', 'hy', 'phone-user', 'caller-operator'),
  ).resolves.toHaveLength(1);
  await expect(
    loadWebchatVoiceHistory('chat', 'hy', 'caller-operator', null),
  ).rejects.toThrow('Voice conversation not found');
});

test('every consult gets the fresh clock and caller timezone after midnight and the DST change', () => {
  vi.useFakeTimers();
  for (const [utc, local] of [
    ['2026-10-08T21:00:00Z', '23:00'],
    ['2026-10-08T22:15:00Z', '00:15'],
    ['2026-10-25T01:30:00Z', '02:30'],
  ]) {
    vi.setSystemTime(new Date(utc));
    const instructions = voiceConsultInstructions('Europe/Berlin');
    expect(instructions).toContain(new Date(utc).toISOString());
    expect(instructions).toContain(local);
    expect(instructions).toContain('Europe/Berlin');
  }
});

test('an unknown device timezone uses normal user context instead of pretending server time is local', () => {
  expect(voiceConsultInstructions()).toContain(
    'Use their timezone from the normal context',
  );
  expect(voiceConsultInstructions()).not.toContain(
    'Current Date & Time on the caller',
  );
});
