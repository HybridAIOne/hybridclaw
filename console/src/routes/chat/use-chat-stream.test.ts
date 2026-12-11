import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ChatStreamApproval,
  ChatStreamResult,
  ChatStreamToolEvent,
} from '../../api/chat-types';
import { reportMcpAppContext } from '../../lib/mcp-app-contexts';
import {
  type ChatHistoryUiData,
  chatHistoryQueryKey,
} from './chat-history-query';
import type { ChatUiMessage } from './chat-ui-message';
import { useChatStream } from './use-chat-stream';

const executeCommandMock = vi.fn();
const steerChatMock = vi.fn();
const requestChatStreamMock = vi.fn();
const nextMsgIdMock = vi.fn();

vi.mock('../../api/chat', () => ({
  executeCommand: (...args: unknown[]) => executeCommandMock(...args),
  steerChat: (...args: unknown[]) => steerChatMock(...args),
}));

vi.mock('../../lib/chat-helpers', async () => {
  const actual = await vi.importActual<typeof import('../../lib/chat-helpers')>(
    '../../lib/chat-helpers',
  );
  return {
    ...actual,
    nextMsgId: (...args: Parameters<typeof actual.nextMsgId>) =>
      nextMsgIdMock(...args),
  };
});

vi.mock('../../lib/chat-stream', () => ({
  requestChatStream: (...args: unknown[]) => requestChatStreamMock(...args),
}));

const TOKEN = 'test-token';
const SESSION_ID = 'session-a';

function makeHarness(initialMessages: ChatUiMessage[] = []) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData<ChatHistoryUiData>(
    chatHistoryQueryKey(TOKEN, SESSION_ID),
    {
      messages: [...initialMessages],
      branchFamilies: new Map(),
      requestedSessionId: SESSION_ID,
      resolvedSessionId: SESSION_ID,
      agentId: null,
      bootstrapAutostart: null,
    },
  );
  let error = '';
  const correctionMock = vi.fn();

  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);

  return {
    wrapper,
    queryClient,
    get messages(): ChatUiMessage[] {
      return (
        queryClient.getQueryData<ChatHistoryUiData>(
          chatHistoryQueryKey(TOKEN, SESSION_ID),
        )?.messages ?? []
      );
    },
    readSession(id: string): ChatHistoryUiData | undefined {
      return queryClient.getQueryData<ChatHistoryUiData>(
        chatHistoryQueryKey(TOKEN, id),
      );
    },
    get error() {
      return error;
    },
    setError(update: React.SetStateAction<string>) {
      error = typeof update === 'function' ? update(error) : update;
    },
    correctionMock,
  };
}

describe('useChatStream', () => {
  beforeEach(() => {
    executeCommandMock.mockReset();
    steerChatMock.mockReset();
    requestChatStreamMock.mockReset();
    nextMsgIdMock.mockReset();
    let nextId = 0;
    nextMsgIdMock.mockImplementation(() => `msg-${++nextId}`);
    // Return 0 so the synchronous callback's `renderFrame = 0` reset is not
    // clobbered by the handle assignment — a real rAF assigns the handle
    // before the callback ever runs.
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
  });

  it('preserves loaded-history pagination while appending a live turn', async () => {
    const harness = makeHarness();
    harness.queryClient.setQueryData<ChatHistoryUiData>(
      chatHistoryQueryKey(TOKEN, SESSION_ID),
      (current) =>
        current && { ...current, nextCursor: '12', hasLoadedOlder: true },
    );
    requestChatStreamMock.mockResolvedValue({
      status: 'success',
      result: 'Answer',
      messageRole: 'assistant',
    } satisfies ChatStreamResult);
    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'user_a',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );
    await act(async () => {
      await result.current.sendMessage('Test request', []);
    });
    expect(harness.readSession(SESSION_ID)).toMatchObject({
      nextCursor: '12',
      hasLoadedOlder: true,
    });
    expect(
      harness.messages.some((message) => message.content === 'Answer'),
    ).toBe(true);
  });

  it('includes an explicit reasoning effort in the chat request', async () => {
    const harness = makeHarness();
    requestChatStreamMock.mockResolvedValue({
      status: 'success',
      result: 'Answer',
      messageRole: 'assistant',
    } satisfies ChatStreamResult);
    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'user_a',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
          reasoningEffort: 'none',
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('Test request', []);
    });

    expect(requestChatStreamMock).toHaveBeenCalledWith(
      '/api/chat',
      expect.objectContaining({
        body: expect.objectContaining({ reasoningEffort: 'none' }),
      }),
    );
  });

  it('sends what the views on screen report with every turn, and no field when none reports', async () => {
    const harness = makeHarness();
    requestChatStreamMock.mockResolvedValue({
      status: 'success',
      result: 'Answer',
      messageRole: 'assistant',
    } satisfies ChatStreamResult);
    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'user_a',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );
    const context = {
      server: 'shop',
      tool: 'show_products',
      resourceUri: 'ui://shop/products.html',
      text: 'The user selected a kettle.',
    };

    reportMcpAppContext('view-1', context);
    await act(async () => {
      await result.current.sendMessage('Is it in stock?', []);
    });
    await act(async () => {
      await result.current.sendMessage('And in red?', []);
    });
    reportMcpAppContext('view-1', null);
    await act(async () => {
      await result.current.sendMessage('Thanks', []);
    });

    expect(
      requestChatStreamMock.mock.calls.map(([, request]) => [
        request.body.mcpApps,
        request.body.mcpAppContext,
      ]),
    ).toEqual([
      [true, [context]],
      [true, [context]],
      [true, undefined],
    ]);
  });

  it.each(['success', 'error'])(
    'retains routing evidence after a %s result',
    async (status) => {
      const harness = makeHarness();
      const routingTrace = {
        version: 1 as const,
        mode: 'direct' as const,
        status: status === 'error' ? ('error' as const) : ('complete' as const),
        durationMs: 10,
        attempts: [],
      };
      requestChatStreamMock.mockResolvedValue({
        status,
        error: status === 'error' ? 'Test failure' : undefined,
        result: 'Answer',
        messageRole: 'assistant',
        routingTrace,
      });
      const { result } = renderHook(
        () =>
          useChatStream({
            token: TOKEN,
            userId: 'user_a',
            getSessionId: () => SESSION_ID,
            setError: harness.setError,
            refreshRecent: vi.fn(),
            onSessionIdCorrection: harness.correctionMock,
          }),
        { wrapper: harness.wrapper },
      );
      await act(async () => {
        await result.current.sendMessage('Test request', []);
      });
      expect(
        harness.messages.find(
          (message) =>
            message.role === (status === 'error' ? 'system' : 'assistant'),
        )?.routingTrace,
      ).toEqual(routingTrace);
    },
  );

  it('keeps replayRequest on hidden-user approval responses', async () => {
    const approval: ChatStreamApproval = {
      type: 'approval',
      approvalId: 'approval-1',
      prompt: 'Need approval',
      allowSession: true,
      allowAgent: true,
      allowAll: true,
    };
    const harness = makeHarness();

    requestChatStreamMock.mockImplementation(
      async (
        _url: string,
        params: {
          callbacks: {
            onApproval: (event: ChatStreamApproval) => void;
          };
        },
      ): Promise<ChatStreamResult> => {
        params.callbacks.onApproval(approval);
        return {
          status: 'ok',
          assistantMessageId: 'assistant-1',
          result: 'Approval requested',
          messageRole: 'approval',
        };
      },
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('/approve session approval-1', [], {
        hideUser: true,
      });
    });

    expect(harness.messages).toHaveLength(1);
    expect(harness.messages[0]).toMatchObject({
      role: 'approval',
      content: 'Approval requested',
      messageId: 'assistant-1',
      replayRequest: {
        content: '/approve session approval-1',
        media: [],
      },
      pendingApproval: approval,
    });
  });

  it('adds addressed presentation to optimistic mentioned user messages', async () => {
    const harness = makeHarness();
    let resolveStream!: (result: ChatStreamResult) => void;
    requestChatStreamMock.mockReturnValue(
      new Promise<ChatStreamResult>((resolve) => {
        resolveStream = resolve;
      }),
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
          resolveAddressedAgentPresentation: (content) =>
            content.includes('@stephan')
              ? {
                  agentId: 'stephan',
                  displayName: 'Stephan Noller',
                  imageUrl: '/api/agent-avatar?agentId=stephan',
                }
              : null,
        }),
      { wrapper: harness.wrapper },
    );

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = result.current.sendMessage('@stephan Läuft bei dir?', []);
    });

    const user = harness.messages.find((msg) => msg.role === 'user');
    expect(user).toMatchObject({
      content: '@stephan Läuft bei dir?',
      addressedAgentPresentation: {
        agentId: 'stephan',
        displayName: 'Stephan Noller',
        imageUrl: '/api/agent-avatar?agentId=stephan',
      },
    });

    await act(async () => {
      resolveStream({
        status: 'ok',
        sessionId: SESSION_ID,
        userMessageId: 'server-user-1',
        assistantMessageId: 'assistant-1',
        result: 'Answer',
        messageRole: 'assistant',
      });
      await sendPromise;
    });
  });

  it('backfills the created user message by local id instead of matching on content', async () => {
    const harness = makeHarness([
      {
        id: 'existing-user',
        role: 'user',
        content: 'repeat this',
        rawContent: 'repeat this',
        sessionId: SESSION_ID,
        messageId: null,
        media: [],
        artifacts: [],
        replayRequest: { content: 'repeat this', media: [] },
      },
    ]);

    requestChatStreamMock.mockImplementation(
      async (
        _url: string,
        params: {
          callbacks: {
            onTextDelta: (delta: string) => void;
          };
        },
      ): Promise<ChatStreamResult> => {
        params.callbacks.onTextDelta('Answer');
        return {
          status: 'ok',
          sessionId: SESSION_ID,
          userMessageId: 'server-user-2',
          assistantMessageId: 'assistant-2',
          result: 'Answer',
          messageRole: 'assistant',
          assistantPresentation: {
            agentId: 'charly',
            displayName: 'Charly',
            imageUrl: null,
          },
        };
      },
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('repeat this', []);
    });

    const existingUser = harness.messages.find(
      (msg) => msg.id === 'existing-user',
    );
    const createdUser = harness.messages.find(
      (msg) => msg.role === 'user' && msg.id !== 'existing-user',
    );
    const assistant = harness.messages.find((msg) => msg.role === 'assistant');

    expect(existingUser?.messageId ?? null).toBeNull();
    expect(createdUser).toMatchObject({
      content: 'repeat this',
      messageId: 'server-user-2',
      sessionId: SESSION_ID,
    });
    expect(assistant).toMatchObject({
      content: 'Answer',
      messageId: 'assistant-2',
      assistantPresentation: {
        agentId: 'charly',
        displayName: 'Charly',
      },
      replayRequest: {
        content: 'repeat this',
        media: [],
      },
    });
  });

  it('keeps finalized routed user messages unchanged', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockResolvedValue({
      status: 'ok',
      sessionId: SESSION_ID,
      userMessageId: 'server-user-1',
      assistantMessageId: 'assistant-1',
      result: 'Answer',
      messageRole: 'assistant',
      addressEnvelope: { to: 'research', from: 'main' },
      assistantPresentation: {
        agentId: 'research',
        displayName: 'Research Agent',
        imageUrl: '/api/agent-avatar?agentId=research',
      },
    });

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('summarize this', []);
    });

    const user = harness.messages.find((msg) => msg.role === 'user');

    expect(user).toMatchObject({
      content: 'summarize this',
      rawContent: 'summarize this',
      replayRequest: {
        content: 'summarize this',
        media: [],
      },
      addressedAgentPresentation: {
        agentId: 'research',
        displayName: 'Research Agent',
        imageUrl: '/api/agent-avatar?agentId=research',
      },
    });
  });

  it('keeps a sent message when the initial history fetch resolves late', async () => {
    const harness = makeHarness();
    let resolveHistory!: (data: ChatHistoryUiData) => void;
    const lateHistory = new Promise<ChatHistoryUiData>((resolve) => {
      resolveHistory = resolve;
    });
    const lateHistoryFetch = harness.queryClient
      .fetchQuery({
        queryKey: chatHistoryQueryKey(TOKEN, SESSION_ID),
        queryFn: () => lateHistory,
        staleTime: 0,
      })
      .catch(() => null);

    requestChatStreamMock.mockResolvedValue({
      status: 'ok',
      sessionId: SESSION_ID,
      userMessageId: 'server-user-1',
      assistantMessageId: 'assistant-1',
      result: 'Queued for delivery to `remote@team@peer-instance`.',
      messageRole: 'command',
      a2aDelivery: {
        messageId: 'a2a-message-1',
        threadId: SESSION_ID,
        recipientAgentId: 'remote@team@peer-instance',
        status: 'pending',
      },
    });

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('@remote@team@peer-instance hello', []);
    });

    expect(harness.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: '@remote@team@peer-instance hello',
        }),
        expect.objectContaining({
          role: 'command',
          a2aDelivery: expect.objectContaining({
            messageId: 'a2a-message-1',
          }),
        }),
      ]),
    );

    await act(async () => {
      resolveHistory({
        messages: [],
        branchFamilies: new Map(),
        requestedSessionId: SESSION_ID,
        resolvedSessionId: SESSION_ID,
        agentId: null,
        bootstrapAutostart: null,
      });
      await lateHistoryFetch;
    });

    expect(harness.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: '@remote@team@peer-instance hello',
        }),
        expect.objectContaining({
          role: 'command',
          a2aDelivery: expect.objectContaining({
            messageId: 'a2a-message-1',
          }),
        }),
      ]),
    );
  });

  it('does not duplicate an existing addressed mention on finalize', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockResolvedValue({
      status: 'ok',
      sessionId: SESSION_ID,
      userMessageId: 'server-user-1',
      assistantMessageId: 'assistant-1',
      result: 'Answer',
      messageRole: 'assistant',
      addressEnvelope: { to: 'research', from: 'main' },
    });

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('@research summarize this', []);
    });

    const user = harness.messages.find((msg) => msg.role === 'user');

    expect(user?.content).toBe('@research summarize this');
  });

  it('allocates a separate local id for the streamed assistant message', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockImplementation(
      async (
        _url: string,
        params: {
          callbacks: {
            onTextDelta: (delta: string) => void;
          };
        },
      ): Promise<ChatStreamResult> => {
        params.callbacks.onTextDelta('Answer');
        return {
          status: 'ok',
          sessionId: SESSION_ID,
          userMessageId: 'server-user-1',
          assistantMessageId: 'assistant-1',
          result: 'Answer',
          messageRole: 'assistant',
        };
      },
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('hello', []);
    });

    // user, thinking placeholder, trace, streamed assistant
    expect(nextMsgIdMock).toHaveBeenCalledTimes(4);
    expect(harness.messages).toHaveLength(2);
    expect(harness.messages[0]?.id).toBe('msg-1');
    expect(harness.messages[1]).toMatchObject({
      id: 'msg-4',
      role: 'assistant',
      content: 'Answer',
      sessionId: SESSION_ID,
      messageId: 'assistant-1',
    });
  });

  it('replaces thinking with a command message for result-only slash command streams', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockResolvedValue({
      status: 'success',
      sessionId: SESSION_ID,
      userMessageId: 'server-user-1',
      assistantMessageId: null,
      result: 'Session agent set to `research` (model: `gpt-5`).',
      messageRole: 'command',
      toolsUsed: [],
    });

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('/agent switch research', []);
    });

    expect(harness.messages).toHaveLength(2);
    expect(
      harness.messages.find((msg) => msg.role === 'thinking'),
    ).toBeUndefined();
    expect(harness.messages[0]).toMatchObject({
      role: 'user',
      content: '/agent switch research',
      messageId: 'server-user-1',
    });
    // Command output is tagged `command` so the UI renders it as a distinct
    // console block, not as an assistant message (and not as a plain `system`
    // notice, which is reserved for errors).
    expect(harness.messages[1]).toMatchObject({
      id: 'msg-4',
      role: 'command',
      content: 'Session agent set to `research` (model: `gpt-5`).',
      messageId: null,
      replayRequest: {
        content: '/agent switch research',
        media: [],
      },
    });
  });

  it('syncs cached session agent and bootstrap status after typed agent switch commands', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockResolvedValue({
      status: 'success',
      sessionId: SESSION_ID,
      userMessageId: 'server-user-1',
      assistantMessageId: null,
      result:
        'Session agent set to `research` (model: `gpt-5`). Hatching will start automatically from `BOOTSTRAP.md`.',
      messageRole: 'command',
      toolsUsed: [],
    });

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('/agent switch research', []);
    });

    const session = harness.readSession(SESSION_ID);
    expect(session?.agentId).toBe('research');
    expect(session?.bootstrapAutostart).toEqual({
      status: 'starting',
      fileName: 'BOOTSTRAP.md',
    });
  });

  it('invalidates the agent selector list after creating an agent from chat', async () => {
    const harness = makeHarness();
    harness.queryClient.setQueryData(
      ['agents-list', TOKEN],
      [{ id: 'main', name: 'Main Agent' }],
    );

    requestChatStreamMock.mockResolvedValue({
      status: 'success',
      sessionId: SESSION_ID,
      userMessageId: 'server-user-1',
      assistantMessageId: null,
      result: 'Agent: nova',
      messageRole: 'command',
      toolsUsed: [],
    });

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('/agent create nova', []);
    });

    expect(
      harness.queryClient.getQueryState(['agents-list', TOKEN])?.isInvalidated,
    ).toBe(true);
  });

  it('renders no bubble for a slash command that produces no visible output', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockResolvedValue({
      status: 'success',
      sessionId: SESSION_ID,
      userMessageId: 'server-user-1',
      assistantMessageId: null,
      result: '',
      messageRole: 'command',
      toolsUsed: [],
    });

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('/quietcommand', []);
    });

    // Only the echoed user message remains: the silent command leaves no
    // command bubble and no lingering thinking placeholder.
    expect(harness.messages).toHaveLength(1);
    expect(harness.messages[0]).toMatchObject({
      role: 'user',
      content: '/quietcommand',
      messageId: 'server-user-1',
    });
    expect(
      harness.messages.some(
        (msg) => msg.role === 'command' || msg.role === 'thinking',
      ),
    ).toBe(false);
  });

  it('tags a failed stream as a `system` message, distinct from command output', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockRejectedValue(new Error('network exploded'));

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('hello', []);
    });

    // Errors stay on the `system` role (rendered as a plain notice). Only
    // genuine slash-command output uses the `command` role / console block.
    const errorMessage = harness.messages.at(-1);
    expect(errorMessage?.role).toBe('system');
    expect(errorMessage?.content).toContain('network exploded');
    expect(harness.messages.some((msg) => msg.role === 'command')).toBe(false);
  });

  it('keeps a plain model reply as an assistant message', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockImplementation(
      async (
        _url: string,
        params: { callbacks: { onTextDelta: (delta: string) => void } },
      ): Promise<ChatStreamResult> => {
        params.callbacks.onTextDelta('A normal answer');
        return {
          status: 'ok',
          sessionId: SESSION_ID,
          userMessageId: 'server-user-1',
          assistantMessageId: 'assistant-1',
          result: 'A normal answer',
          messageRole: 'assistant',
        };
      },
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage(
        '/unknowncommand still goes to model',
        [],
      );
    });

    expect(harness.messages[1]).toMatchObject({
      role: 'assistant',
      content: 'A normal answer',
    });
  });

  it('notifies when the server resolves an effective model', async () => {
    const harness = makeHarness();
    const onModelResolved = vi.fn();

    requestChatStreamMock.mockResolvedValue({
      status: 'ok',
      sessionId: SESSION_ID,
      userMessageId: 'server-user-1',
      assistantMessageId: 'assistant-1',
      result: 'Answer',
      messageRole: 'assistant',
      model: 'hybridai/grok-4.20-0309-non-reasoning',
    });

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
          onModelResolved,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('hello', []);
    });

    expect(onModelResolved).toHaveBeenCalledWith(
      'hybridai/grok-4.20-0309-non-reasoning',
    );
  });

  it('removes the thinking placeholder and appends one system error on stream failure', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockRejectedValue(new Error('Gateway exploded'));

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('hello', []);
    });

    expect(harness.messages).toHaveLength(2);
    expect(harness.messages.map((msg) => msg.role)).toEqual(['user', 'system']);
    expect(
      harness.messages.find((msg) => msg.role === 'thinking'),
    ).toBeUndefined();
    expect(harness.messages[1]).toMatchObject({
      role: 'system',
      content: 'Error: Gateway exploded',
      sessionId: SESSION_ID,
    });
  });

  it('returns false and sets an error when a concurrent send is rejected', async () => {
    const harness = makeHarness();
    let resolveStream: ((value: ChatStreamResult) => void) | null = null;

    requestChatStreamMock.mockImplementation(
      () =>
        new Promise<ChatStreamResult>((resolve) => {
          resolveStream = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    let firstSend: Promise<boolean>;
    act(() => {
      firstSend = result.current.sendMessage('hello', []);
    });

    let accepted = true;
    await act(async () => {
      accepted = await result.current.sendMessage(
        '/approve session approval-1',
        [],
        {
          hideUser: true,
        },
      );
    });

    expect(accepted).toBe(false);
    expect(harness.error).toBe(
      'Wait for the current run to finish before sending another message.',
    );
    expect(requestChatStreamMock).toHaveBeenCalledTimes(1);
    expect(
      harness.messages.filter((msg) => msg.role === 'thinking'),
    ).toHaveLength(1);

    await act(async () => {
      resolveStream?.({
        status: 'ok',
        sessionId: SESSION_ID,
        userMessageId: 'server-user-1',
        assistantMessageId: 'assistant-1',
        result: 'Answer',
        messageRole: 'assistant',
      });
      await firstSend;
    });
  });

  it.each([
    { accepted: true, shown: true },
    { accepted: false, shown: false },
  ])(
    'steers the running turn (accepted: $accepted)',
    async ({ accepted, shown }) => {
      const harness = makeHarness();
      let resolveStream: ((value: ChatStreamResult) => void) | null = null;
      requestChatStreamMock.mockImplementation(
        () =>
          new Promise<ChatStreamResult>((resolve) => {
            resolveStream = resolve;
          }),
      );
      steerChatMock.mockResolvedValue({ accepted });
      const { result } = renderHook(
        () =>
          useChatStream({
            token: TOKEN,
            userId: 'user_a',
            getSessionId: () => SESSION_ID,
            setError: harness.setError,
            refreshRecent: vi.fn(),
            onSessionIdCorrection: harness.correctionMock,
          }),
        { wrapper: harness.wrapper },
      );

      let send: Promise<boolean>;
      act(() => {
        send = result.current.sendMessage('first', []);
      });
      let steered: boolean | undefined;
      await act(async () => {
        steered = await result.current.steerMessage(SESSION_ID, 'second');
      });

      expect(steered).toBe(accepted);
      expect(steerChatMock).toHaveBeenCalledWith(TOKEN, SESSION_ID, 'second');
      expect(harness.messages.map((m) => `${m.role}:${m.content}`)).toEqual([
        'user:first',
        'trace:',
        ...(shown ? ['user:second'] : []),
        'thinking:',
      ]);

      await act(async () => {
        resolveStream?.({
          status: 'success',
          result: 'Answer',
          messageRole: 'assistant',
        });
        await send;
      });
      expect(harness.messages.map((m) => m.content)).toEqual([
        'first',
        ...(shown ? ['second'] : []),
        'Answer',
      ]);
    },
  );

  it('steers only the session whose turn is running', async () => {
    const harness = makeHarness();
    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'user_a',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );
    await expect(result.current.steerMessage(SESSION_ID, 'note')).resolves.toBe(
      false,
    );
    expect(steerChatMock).not.toHaveBeenCalled();
  });

  it('collects thinking and tool events into a trace and collapses it on finalize', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockImplementation(
      async (
        _url: string,
        params: {
          callbacks: {
            onTextDelta: (delta: string) => void;
            onThinkingDelta?: (delta: string) => void;
            onToolEvent?: (event: ChatStreamToolEvent) => void;
          };
        },
      ): Promise<ChatStreamResult> => {
        params.callbacks.onThinkingDelta?.('Weighing ');
        params.callbacks.onThinkingDelta?.('options');
        params.callbacks.onToolEvent?.({
          type: 'tool',
          toolName: 'exec',
          phase: 'start',
          preview: 'npm test',
        });
        params.callbacks.onToolEvent?.({
          type: 'tool',
          toolName: 'exec',
          phase: 'finish',
          preview: 'ok',
          durationMs: 420,
        });
        params.callbacks.onTextDelta('Answer');
        return {
          status: 'ok',
          sessionId: SESSION_ID,
          userMessageId: 'server-user-1',
          assistantMessageId: 'assistant-1',
          result: 'Answer',
          messageRole: 'assistant',
        };
      },
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('hello', []);
    });

    // Consecutive thinking deltas merge into one step; the tool start/finish
    // pair collapses into a single completed step.
    const trace = harness.messages.find((msg) => msg.role === 'trace');
    expect(trace).toMatchObject({
      role: 'trace',
      done: true,
      steps: [
        { kind: 'thinking', text: 'Weighing options' },
        {
          kind: 'tool',
          toolName: 'exec',
          status: 'done',
          argsPreview: 'npm test',
          resultPreview: 'ok',
          durationMs: 420,
        },
      ],
    });
    const roles = harness.messages.map((msg) => msg.role);
    expect(roles.indexOf('trace')).toBeLessThan(roles.indexOf('assistant'));
  });

  it('pairs parallel same-name tool results with their calls by call id', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockImplementation(
      async (
        _url: string,
        params: {
          callbacks: {
            onTextDelta: (delta: string) => void;
            onToolEvent?: (event: ChatStreamToolEvent) => void;
          };
        },
      ): Promise<ChatStreamResult> => {
        const tool = (
          phase: 'start' | 'finish',
          toolCallId: string,
          preview: string,
          durationMs?: number,
        ) =>
          params.callbacks.onToolEvent?.({
            type: 'tool',
            toolName: 'web_search',
            toolCallId,
            phase,
            preview,
            durationMs,
          });
        tool('start', 'call_a', 'site:a.example');
        tool('start', 'call_b', 'site:b.example');
        // The first call finishes first: pairing by name alone would put its
        // result on the most recent running call, call_b.
        tool('finish', 'call_a', 'a results', 801);
        tool('finish', 'call_b', 'b results', 4700);
        params.callbacks.onTextDelta('Answer');
        return {
          status: 'ok',
          sessionId: SESSION_ID,
          result: 'Answer',
          messageRole: 'assistant',
        };
      },
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('hello', []);
    });

    const trace = harness.messages.find((msg) => msg.role === 'trace');
    expect(trace).toMatchObject({
      steps: [
        {
          argsPreview: 'site:a.example',
          resultPreview: 'a results',
          durationMs: 801,
        },
        {
          argsPreview: 'site:b.example',
          resultPreview: 'b results',
          durationMs: 4700,
        },
      ],
    });
  });

  it('keeps the thinking dots during trace-only updates until answer text streams', async () => {
    const harness = makeHarness();
    let resolveStream!: (value: ChatStreamResult) => void;
    let callbacks!: {
      onTextDelta: (delta: string) => void;
      onToolEvent?: (event: ChatStreamToolEvent) => void;
    };

    requestChatStreamMock.mockImplementation(
      (_url: string, params: { callbacks: typeof callbacks }) =>
        new Promise<ChatStreamResult>((resolve) => {
          callbacks = params.callbacks;
          resolveStream = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.sendMessage('hello', []);
    });

    act(() => {
      callbacks.onToolEvent?.({
        type: 'tool',
        toolName: 'read',
        phase: 'start',
        preview: 'apps.ts',
      });
    });

    // Tool activity alone must not spawn an (empty) answer bubble.
    expect(harness.messages.some((msg) => msg.role === 'thinking')).toBe(true);
    expect(harness.messages.some((msg) => msg.role === 'assistant')).toBe(
      false,
    );
    expect(harness.messages.find((msg) => msg.role === 'trace')).toMatchObject({
      done: false,
      steps: [{ kind: 'tool', toolName: 'read', status: 'running' }],
    });

    act(() => {
      callbacks.onTextDelta('Hi');
    });
    expect(harness.messages.some((msg) => msg.role === 'thinking')).toBe(false);
    expect(harness.messages.find((msg) => msg.role === 'draft')).toMatchObject({
      content: 'Hi',
    });
    expect(harness.messages.some((msg) => msg.role === 'assistant')).toBe(
      false,
    );

    await act(async () => {
      resolveStream({
        status: 'ok',
        sessionId: SESSION_ID,
        userMessageId: 'server-user-1',
        assistantMessageId: 'assistant-1',
        result: 'Hi',
        messageRole: 'assistant',
      });
      await sendPromise;
    });

    expect(
      harness.messages.find((msg) => msg.role === 'assistant'),
    ).toMatchObject({
      content: 'Hi',
    });
    expect(harness.messages.some((msg) => msg.role === 'draft')).toBe(false);
  });

  it('streams no-trace assistant text as an assistant preview', async () => {
    const harness = makeHarness();
    let resolveStream!: (value: ChatStreamResult) => void;
    let callbacks!: {
      onTextDelta: (delta: string) => void;
    };

    requestChatStreamMock.mockImplementation(
      (_url: string, params: { callbacks: typeof callbacks }) =>
        new Promise<ChatStreamResult>((resolve) => {
          callbacks = params.callbacks;
          resolveStream = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.sendMessage('hello', []);
    });

    act(() => {
      callbacks.onTextDelta('Plain answer.');
    });

    expect(
      harness.messages.find((msg) => msg.role === 'assistant'),
    ).toMatchObject({
      content: 'Plain answer.',
    });
    expect(harness.messages.some((msg) => msg.role === 'draft')).toBe(false);

    await act(async () => {
      resolveStream({
        status: 'ok',
        sessionId: SESSION_ID,
        userMessageId: 'server-user-1',
        assistantMessageId: 'assistant-1',
        result: 'Plain answer.',
        messageRole: 'assistant',
      });
      await sendPromise;
    });
  });

  it('moves streamed assistant text into the trace when a tool starts', async () => {
    const harness = makeHarness();
    let resolveStream!: (value: ChatStreamResult) => void;
    let callbacks!: {
      onTextDelta: (delta: string) => void;
      onToolEvent?: (event: ChatStreamToolEvent) => void;
    };

    requestChatStreamMock.mockImplementation(
      (_url: string, params: { callbacks: typeof callbacks }) =>
        new Promise<ChatStreamResult>((resolve) => {
          callbacks = params.callbacks;
          resolveStream = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.sendMessage('hello', []);
    });

    act(() => {
      callbacks.onTextDelta('I need a location first.');
    });
    expect(
      harness.messages.find((msg) => msg.role === 'assistant'),
    ).toMatchObject({
      content: 'I need a location first.',
    });
    expect(harness.messages.some((msg) => msg.role === 'draft')).toBe(false);

    act(() => {
      callbacks.onToolEvent?.({
        type: 'tool',
        toolName: 'message',
        phase: 'start',
        preview: 'run message send',
      });
    });

    expect(harness.messages.some((msg) => msg.role === 'assistant')).toBe(
      false,
    );
    expect(harness.messages.some((msg) => msg.role === 'draft')).toBe(false);
    expect(harness.messages.find((msg) => msg.role === 'trace')).toMatchObject({
      done: false,
      steps: [
        { kind: 'draft', text: 'I need a location first.' },
        {
          kind: 'tool',
          toolName: 'message',
          status: 'running',
          argsPreview: 'run message send',
        },
      ],
    });

    act(() => {
      callbacks.onToolEvent?.({
        type: 'tool',
        toolName: 'message',
        phase: 'finish',
        preview: 'ok',
        durationMs: 200,
      });
      callbacks.onTextDelta('Final answer.');
    });

    await act(async () => {
      resolveStream({
        status: 'ok',
        sessionId: SESSION_ID,
        userMessageId: 'server-user-1',
        assistantMessageId: 'assistant-1',
        result: 'Final answer.',
        messageRole: 'assistant',
      });
      await sendPromise;
    });

    expect(
      harness.messages.find((msg) => msg.role === 'assistant'),
    ).toMatchObject({
      content: 'Final answer.',
    });
    expect(harness.messages.some((msg) => msg.role === 'draft')).toBe(false);
    expect(harness.messages.find((msg) => msg.role === 'trace')).toMatchObject({
      done: true,
      steps: [
        { kind: 'draft', text: 'I need a location first.' },
        {
          kind: 'tool',
          toolName: 'message',
          status: 'done',
          argsPreview: 'run message send',
          resultPreview: 'ok',
          durationMs: 200,
        },
      ],
    });
  });

  it('keeps a finalized trace when the stream fails', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockImplementation(
      async (
        _url: string,
        params: {
          callbacks: {
            onToolEvent?: (event: ChatStreamToolEvent) => void;
          };
        },
      ): Promise<ChatStreamResult> => {
        params.callbacks.onToolEvent?.({
          type: 'tool',
          toolName: 'exec',
          phase: 'start',
          preview: 'do things',
        });
        throw new Error('boom');
      },
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('hello', []);
    });

    // The trace survives (collapsed) so the failed run stays inspectable.
    expect(harness.messages.map((msg) => msg.role)).toEqual([
      'user',
      'trace',
      'system',
    ]);
    expect(harness.messages[1]).toMatchObject({
      role: 'trace',
      done: true,
      steps: [{ kind: 'tool', toolName: 'exec', status: 'running' }],
    });
  });

  it('invokes onSessionIdCorrection when the server returns a different sessionId', async () => {
    const harness = makeHarness();

    requestChatStreamMock.mockImplementation(
      async (): Promise<ChatStreamResult> => ({
        status: 'ok',
        sessionId: 'session-b-corrected',
        userMessageId: 'server-user-1',
        assistantMessageId: 'assistant-1',
        result: 'Answer',
        messageRole: 'assistant',
      }),
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    await act(async () => {
      await result.current.sendMessage('hello', []);
    });

    expect(harness.correctionMock).toHaveBeenCalledWith('session-b-corrected');
  });

  it('writes streamed updates to the session captured at send start, even if getSessionId changes mid-stream', async () => {
    const harness = makeHarness();
    let liveSessionId = SESSION_ID;

    let resolveStream: ((value: ChatStreamResult) => void) | null = null;
    let onTextDelta: ((delta: string) => void) | null = null;
    requestChatStreamMock.mockImplementation(
      (
        _url: string,
        params: { callbacks: { onTextDelta: (delta: string) => void } },
      ) =>
        new Promise<ChatStreamResult>((resolve) => {
          onTextDelta = params.callbacks.onTextDelta;
          resolveStream = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'web-user-1',
          getSessionId: () => liveSessionId,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );

    let sendPromise: Promise<boolean>;
    act(() => {
      sendPromise = result.current.sendMessage('Hello from A', []);
    });

    // Simulate user navigating to a different session mid-stream.
    liveSessionId = 'session-b';

    // Deliberately streamed after the flip — targetSessionId was captured at
    // send start, so the write must still land on session A's cache.
    act(() => {
      onTextDelta?.('Reply from A');
    });

    await act(async () => {
      resolveStream?.({
        status: 'ok',
        sessionId: SESSION_ID,
        userMessageId: 'server-user-1',
        assistantMessageId: 'assistant-1',
        result: 'Reply from A',
        messageRole: 'assistant',
      });
      await sendPromise;
    });

    const sessionA = harness.readSession(SESSION_ID);
    expect(
      sessionA?.messages.some(
        (msg) => msg.role === 'user' && msg.content === 'Hello from A',
      ),
    ).toBe(true);
    expect(
      sessionA?.messages.some(
        (msg) => msg.role === 'assistant' && msg.content === 'Reply from A',
      ),
    ).toBe(true);

    // Session B's cache must not be polluted with session A's stream output.
    expect(harness.readSession('session-b')).toBeUndefined();
  });

  it('preserves draft metadata and final approval facts even without a streamed event', async () => {
    const harness = makeHarness();
    const emailDraft = {
      from: 'pat@example.com',
      to: ['lee@example.com'],
      subject: 'Friday',
      body: 'See you then.',
      reply: 'Please review.',
    };
    const pendingApproval = {
      approvalId: 'mail-1',
      prompt: 'Send email?',
      intent: 'send email',
      reason: 'external communication',
      reviewArguments: JSON.stringify(emailDraft),
      allowSession: false,
      allowAgent: true,
      allowAll: false,
      expiresAt: null,
    };
    const cost = { eur: 0, free: true, requests: 1 };
    const costEstimate = { low: 0, high: 0, free: true, requests: 2 };
    const receipt = { version: 1 as const, items: [], more: 0 };
    requestChatStreamMock.mockResolvedValue({
      status: 'success',
      messageRole: 'approval',
      result: 'Review',
      assistantMessageId: 42,
      emailDraft,
      pendingApproval,
      cost,
      costEstimate,
      receipt,
      scope: 'work',
      apps: [{ id: 'app-1', title: 'Plan', kind: 'web' }],
    });
    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'pat',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );
    await act(async () => {
      await result.current.sendMessage('/approve yes mail-0', [], {
        hideUser: true,
      });
    });
    expect(harness.messages.at(-1)).toMatchObject({
      messageId: 42,
      emailDraft,
      pendingApproval: { ...pendingApproval, type: 'approval' },
      cost,
      costEstimate,
      receipt,
      scope: 'work',
      apps: [{ id: 'app-1' }],
    });
  });
  it('returns false on a failed turn so review actions can report failure', async () => {
    const harness = makeHarness();
    requestChatStreamMock.mockRejectedValue(new Error('Connection failed'));
    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'pat',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );
    let completed = true;
    await act(async () => {
      completed = await result.current.sendMessage(
        'Send the reviewed draft.',
        [],
      );
    });
    expect(completed).toBe(false);
    expect(harness.messages.at(-1)?.content).toContain('Connection failed');
  });
  it('retains structured browser and slide tool payloads in the live trace', async () => {
    const harness = makeHarness();
    const browser = {
      url: 'https://example.com/page',
      title: 'Example',
      frame: '/workspace/frame.jpg',
    };
    const slideSamples = {
      looks: [{ title: 'Clean', image: '/workspace/slide.png' }],
    };
    requestChatStreamMock.mockImplementation(async (_url, options) => {
      options.callbacks.onToolEvent({
        type: 'tool',
        phase: 'start',
        toolName: 'browser',
        toolCallId: 'call-1',
      });
      options.callbacks.onToolEvent({
        type: 'tool',
        phase: 'finish',
        toolName: 'browser',
        toolCallId: 'call-1',
        browser,
        slideSamples,
      });
      return {
        status: 'success',
        messageRole: 'assistant',
        result: 'Review complete.',
      };
    });
    const { result } = renderHook(
      () =>
        useChatStream({
          token: TOKEN,
          userId: 'pat',
          getSessionId: () => SESSION_ID,
          setError: harness.setError,
          refreshRecent: vi.fn(),
          onSessionIdCorrection: harness.correctionMock,
        }),
      { wrapper: harness.wrapper },
    );
    await act(async () => {
      await result.current.sendMessage('Review the page.', []);
    });
    const trace = harness.messages.find((message) => message.role === 'trace');
    expect(trace?.role === 'trace' && trace.steps).toMatchObject([
      { kind: 'tool', browser, slideSamples },
    ]);
  });
});
