import { afterEach, expect, test, vi } from 'vitest';

import type { MemoryBackend } from '../src/memory/memory-service.js';
import type { Session, StoredMessage } from '../src/types/session.js';

function makeSession(partial?: Partial<Session>): Session {
  return {
    id: 'session:test',
    session_key: 'session:test',
    main_session_key: 'session:test',
    is_current: 1,
    guild_id: null,
    channel_id: 'channel:test',
    agent_id: 'main',
    model: 'gpt-5-nano',
    message_count: 0,
    session_summary: null,
    summary_updated_at: null,
    compaction_count: 0,
    memory_flush_at: null,
    full_auto_enabled: 0,
    full_auto_prompt: null,
    full_auto_started_at: null,
    show_mode: 'all',
    approval_mode: 'auto',
    created_at: new Date().toISOString(),
    last_active: new Date().toISOString(),
    reset_count: 0,
    reset_at: null,
    title: null,
    title_source: null,
    ...(partial || {}),
  };
}

function makeBackend(): MemoryBackend {
  return {
    transaction: operation => operation(),
    resetSessionIfExpired: () => false,
    getOrCreateSession: () => makeSession(),
    getSessionById: () => makeSession(),
    getConversationHistory: () => [] as StoredMessage[],
    getConversationHistoryPage: () => ({
      agentId: null,
      sessionKey: null,
      mainSessionKey: null,
      history: [] as StoredMessage[],
      branchFamilies: [],
    }),
    getRecentMessages: () => [] as StoredMessage[],
    get: () => null,
    set: () => {},
    delete: () => false,
    list: () => [],
    appendCanonicalMessages: () => ({
      canonical_id: 'canon-1',
      agent_id: 'main',
      user_id: 'user',
      messages: [],
      compaction_cursor: 0,
      compacted_summary: null,
      message_count: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }),
    getCanonicalContext: () => ({ summary: null, recent_messages: [] }),
    addKnowledgeEntity: () => 'entity-1',
    addKnowledgeRelation: () => 'relation-1',
    queryKnowledgeGraph: () => [],
    getCompactionCandidateMessages: () => null,
    storeMessage: () => 1,
    storeSemanticMemory: () => 1,
    hasRecallableSemanticMemories: () => false,
    recallSemanticMemories: () => [],
    forgetSemanticMemory: () => false,
    decaySemanticMemories: () => 0,
    clearSessionHistory: () => 0,
    deleteMessagesBeforeId: () => 0,
    deleteMessagesByIds: () => 0,
    updateSessionSummary: () => {},
    markSessionMemoryFlush: () => {},
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('../src/providers/auxiliary.js');
});

test('MemoryService routes compaction prompts through the compression auxiliary caller', async () => {
  const callAuxiliaryModel = vi.fn(async () => ({
    provider: 'lmstudio',
    model: 'lmstudio/qwen/qwen2.5-instruct',
    content: '## Goals\n- Keep durable context.\n',
  }));
  vi.doMock('../src/providers/auxiliary.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/providers/auxiliary.js')
    >('../src/providers/auxiliary.js');
    return {
      ...actual,
      callAuxiliaryModel,
    };
  });

  const { MemoryService } = await import('../src/memory/memory-service.js');
  const service = new MemoryService(makeBackend(), undefined, {
    embed: () => null,
  });

  const summary = await (
    service as MemoryService & {
      runCompactionPrompt: (params: {
        session: Session;
        systemPrompt: string;
        userPrompt: string;
        stageKind: 'single' | 'part' | 'merge';
        stageIndex: number;
        stageTotal: number;
      }) => Promise<string>;
    }
  ).runCompactionPrompt({
    session: makeSession(),
    systemPrompt: 'Compress this session.',
    userPrompt: 'Here is the transcript.',
    stageKind: 'single',
    stageIndex: 0,
    stageTotal: 1,
  });

  expect(summary).toContain('## Goals');
  expect(callAuxiliaryModel).toHaveBeenCalledWith({
    task: 'compression',
    agentId: 'main',
    sessionId: 'session:test',
    fallbackModel: 'gpt-5-nano',
    messages: [
      { role: 'system', content: 'Compress this session.' },
      { role: 'user', content: 'Here is the transcript.' },
    ],
  });
});
