import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';
import {
  compactConversation,
  summarizeWithFallback,
} from '../src/memory/compaction.js';
import type { Session, StoredMessage } from '../src/types/session.js';
import { useTempDir } from './test-utils.js';

function makeSession(partial?: Partial<Session>): Session {
  return {
    id: 'session:compact',
    session_key: 'session:compact',
    main_session_key: 'session:compact',
    is_current: 1,
    guild_id: null,
    channel_id: 'channel:compact',
    agent_id: 'main',
    model: 'gpt-5-nano',
    message_count: 0,
    session_summary: '## Goals\n- Existing durable context.\n',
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

function makeMessage(
  id: number,
  role: StoredMessage['role'],
  content: string,
): StoredMessage {
  return {
    id,
    session_id: 'session:compact',
    user_id: role === 'assistant' ? 'assistant' : 'user',
    username: role === 'assistant' ? null : 'user',
    role,
    content,
    created_at: new Date(1_700_000_000_000 + id * 1_000).toISOString(),
  };
}

function makeStructuredSummary(label: string): string {
  return [
    '## Goals',
    `- ${label} goals`,
    '',
    '## Constraints',
    '- Keep identifiers exact.',
    '',
    '## Progress',
    `- ${label} progress`,
    '',
    '## Key Decisions',
    `- ${label} decisions`,
    '',
    '## Next Steps',
    `- ${label} next steps`,
    '',
    '## Key Context',
    `- ${label} context`,
  ].join('\n');
}

const makeArchiveDir = useTempDir('hybridclaw-compact-');

describe('memory compaction', () => {
  test('summaries receive tool evidence with its owning assistant message, not the turn context', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-tool-compaction-'));
    const toolHistory = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call-a',
            type: 'function',
            function: { name: 'read', arguments: '{"path":"report.txt"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call-a', content: 'Inventory count: 42' },
    ];
    const prompts: string[] = [];
    try {
      await compactConversation({
        session: makeSession(),
        messages: [
          {
            ...makeMessage(1, 'user', 'Read the inventory'),
            dynamic_context:
              '<context>\nDate (UTC): 2026-10-02\n</context>\n\n## Open Todos\n- stale-todo',
          },
          {
            ...makeMessage(2, 'assistant', 'Done'),
            tool_history_json: JSON.stringify(toolHistory),
          },
          makeMessage(3, 'user', 'Next'),
          makeMessage(4, 'assistant', 'Continuing'),
        ],
        backend: {
          deleteMessagesByIds: (_id, ids) => ids.length,
          storeSemanticMemory: () => 1,
          updateSessionSummary: () => {},
        },
        promptRunner: {
          run: async ({ userPrompt }) => {
            prompts.push(userPrompt);
            return makeStructuredSummary('Inventory count: 42');
          },
        },
        config: {
          keepRecentMessages: 1,
          compactRatio: 0.9,
          archiveBaseDir: root,
        },
      });
      expect(prompts.join('\n')).toContain('Inventory count: 42');
      expect(prompts.join('\n')).toContain('call-a');
      expect(prompts.join('\n')).toContain('report.txt');
      expect(prompts.join('\n')).not.toContain('stale-todo');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  test('compactConversation preserves system messages and a recent tail', async () => {
    const archiveBaseDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-compact-tail-'),
    );
    const messages = [
      makeMessage(1, 'system', 'System instruction'),
      makeMessage(2, 'user', 'User asks for a release plan'),
      makeMessage(3, 'assistant', 'Assistant outlines the first plan'),
      makeMessage(4, 'user', 'User adds a deadline and team size'),
      makeMessage(5, 'assistant', 'Assistant revises the plan'),
      makeMessage(6, 'user', 'User asks for risk tracking'),
      makeMessage(7, 'assistant', 'Assistant adds risks and owners'),
    ];
    const deletedIds: number[][] = [];

    const result = await compactConversation({
      session: makeSession(),
      messages,
      backend: {
        deleteMessagesByIds: (_sessionId, ids) => {
          deletedIds.push([...ids]);
          return ids.length;
        },
        storeSemanticMemory: () => 1,
        updateSessionSummary: () => {},
      },
      promptRunner: {
        run: async () => makeStructuredSummary('recent-tail'),
      },
      embed: () => [0.5, 0.5],
      config: {
        archiveBaseDir,
        keepRecentMessages: 3,
        compactRatio: 0.7,
      },
    });

    expect(result.messagesCompacted).toBe(3);
    expect(result.messagesPreserved).toBe(4);
    expect(deletedIds[0]).toEqual([2, 3, 4]);
  });

  test('compactConversation honors an explicit retained message count', async () => {
    const archiveBaseDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-compact-retain-'),
    );
    const messages = [
      makeMessage(1, 'system', 'System instruction'),
      makeMessage(2, 'user', 'User asks for a release plan'),
      makeMessage(3, 'assistant', 'Assistant outlines the first plan'),
      makeMessage(4, 'user', 'User adds a deadline and team size'),
      makeMessage(5, 'assistant', 'Assistant revises the plan'),
      makeMessage(6, 'user', 'User asks for risk tracking'),
      makeMessage(7, 'assistant', 'Assistant adds risks and owners'),
    ];
    const deletedIds: number[][] = [];

    const result = await compactConversation({
      session: makeSession(),
      messages,
      backend: {
        deleteMessagesByIds: (_sessionId, ids) => {
          deletedIds.push([...ids]);
          return ids.length;
        },
        storeSemanticMemory: () => 1,
        updateSessionSummary: () => {},
      },
      promptRunner: {
        run: async () => makeStructuredSummary('explicit-retain'),
      },
      embed: () => [0.5, 0.5],
      config: { archiveBaseDir, keepRecentMessages: 1, compactRatio: 0.9 },
      retainRecentCount: 4,
    });

    expect(result.messagesCompacted).toBe(2);
    expect(result.messagesPreserved).toBe(5);
    expect(deletedIds[0]).toEqual([2, 3]);
  });

  test('compactConversation archives transcript, stores semantic memory, and deletes only compacted messages', async () => {
    const archiveBaseDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-compact-'),
    );
    const detail = 'Include dates, owners, risks, and dependencies. '.repeat(
      12,
    );
    const messages = [
      makeMessage(1, 'user', `Kick off release planning. ${detail}`),
      makeMessage(2, 'assistant', `Drafting the first release plan. ${detail}`),
      makeMessage(3, 'user', `Need dates, owners, and blockers. ${detail}`),
      makeMessage(4, 'assistant', `Adding dates and owners now. ${detail}`),
      makeMessage(
        5,
        'user',
        `Also keep recent context available for follow-up work. ${detail}`,
      ),
      makeMessage(
        6,
        'assistant',
        `Recent context will remain preserved after compaction. ${detail}`,
      ),
    ];

    const storedSemantic: Array<Record<string, unknown>> = [];
    const updatedSummaries: string[] = [];
    const deletedIds: number[][] = [];
    const result = await compactConversation({
      session: makeSession(),
      messages,
      backend: {
        deleteMessagesByIds: (_sessionId, ids) => {
          deletedIds.push([...ids]);
          return ids.length;
        },
        storeSemanticMemory: (params) => {
          storedSemantic.push(params as Record<string, unknown>);
          return 1;
        },
        updateSessionSummary: (_sessionId, summary) => {
          updatedSummaries.push(summary);
        },
      },
      promptRunner: {
        run: async () => makeStructuredSummary('single-stage'),
      },
      embed: () => [0.5, 0.5],
      config: {
        archiveBaseDir,
        keepRecentMessages: 2,
        compactRatio: 0.7,
      },
    });

    expect(result.archivePath.startsWith(archiveBaseDir)).toBe(true);
    expect(fs.existsSync(result.archivePath)).toBe(true);
    expect(result.messagesCompacted).toBeGreaterThan(0);
    expect(result.messagesPreserved).toBeGreaterThanOrEqual(2);
    expect(result.tokensAfter).toBeLessThan(result.tokensBefore);
    expect(storedSemantic).toHaveLength(1);
    expect(storedSemantic[0]?.source).toBe('compaction');
    expect(storedSemantic[0]?.scope).toBe('session');
    expect(storedSemantic[0]?.confidence).toBe(0.95);
    expect(updatedSummaries[0]).toContain('## Goals');
    expect(deletedIds[0]?.length).toBe(result.messagesCompacted);

    expect(
      fs.readdirSync(path.join(archiveBaseDir, 'session_compact')),
    ).toEqual([path.basename(result.archivePath)]);
  });

  test('compactConversation uses multi-stage summarization for large histories', async () => {
    const archiveBaseDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-compact-stages-'),
    );
    const largeBody = 'x'.repeat(4_800);
    const messages = Array.from({ length: 80 }, (_, index) =>
      makeMessage(
        index + 1,
        index % 2 === 0 ? 'user' : 'assistant',
        `Message ${index + 1}: ${largeBody}`,
      ),
    );
    const stageKinds: string[] = [];

    const result = await compactConversation({
      session: makeSession(),
      messages,
      backend: {
        deleteMessagesByIds: (_sessionId, ids) => ids.length,
        storeSemanticMemory: () => 1,
        updateSessionSummary: () => {},
      },
      promptRunner: {
        run: async ({ stageKind, stageIndex }) => {
          stageKinds.push(`${stageKind}:${stageIndex}`);
          return makeStructuredSummary(`${stageKind}-${stageIndex}`);
        },
      },
      config: {
        archiveBaseDir,
        keepRecentMessages: 3,
        compactRatio: 0.7,
      },
    });

    expect(result.stages.some((stage) => stage.kind === 'part')).toBe(true);
    expect(result.stages.some((stage) => stage.kind === 'merge')).toBe(true);
    expect(stageKinds.some((stage) => stage.startsWith('part:'))).toBe(true);
    expect(stageKinds.some((stage) => stage.startsWith('merge:'))).toBe(true);
  });

  test('a session deleted while its summary is produced gets no archive back', async () => {
    const archiveBaseDir = makeArchiveDir();

    await compactConversation({
      session: makeSession(),
      messages: [
        makeMessage(1, 'user', 'first'),
        makeMessage(2, 'assistant', 'second'),
        makeMessage(3, 'user', 'third'),
      ],
      backend: {
        deleteMessagesByIds: (_sessionId, ids) => ids.length,
        storeSemanticMemory: () => 1,
        updateSessionSummary: () => {},
      },
      promptRunner: {
        run: async () => {
          // What deleting the chat or resetting its agent does meanwhile.
          fs.rmSync(path.join(archiveBaseDir, 'session_compact'), {
            recursive: true,
            force: true,
          });
          return makeStructuredSummary('deleted-meanwhile');
        },
      },
      config: { archiveBaseDir },
      retainRecentCount: 1,
    });

    expect(fs.readdirSync(archiveBaseDir)).toEqual([]);
  });
});

describe('a summary the model does not produce', () => {
  const outage = async (): Promise<string> => {
    throw new Error('Provider API error 502');
  };
  // More than half of the model's context window: no summary prompt holds it.
  const oversized = makeMessage(2, 'user', 'x'.repeat(2_000_000));
  const small = [
    makeMessage(1, 'user', 'first'),
    makeMessage(3, 'assistant', 'third'),
  ];
  const summarize = (
    messages: StoredMessage[],
    run: (userPrompt: string) => Promise<string>,
  ) => {
    const promptRunner = { run: vi.fn(({ userPrompt }) => run(userPrompt)) };
    const summary = summarizeWithFallback({
      session: makeSession(),
      promptRunner,
      messages,
      targetTokens: 1_000,
      stageKind: 'part',
      stageIndex: 0,
      stageTotal: 1,
      config: {
        keepRecentMessages: 3,
        compactRatio: 0.7,
        baseChunkRatio: 0.4,
        minChunkRatio: 0.15,
        safetyMargin: 1.2,
        maxSingleStageTokens: 50_000,
        minSummaryTokens: 180,
        maxSummaryTokens: 1_800,
        maxSummaryChars: 8_000,
      },
    });
    return { promptRunner, summary };
  };

  test('compaction rejects and leaves the session and the archive untouched', async () => {
    const archiveBaseDir = makeArchiveDir();
    const backend = {
      deleteMessagesByIds: vi.fn((_id: string, ids: number[]) => ids.length),
      storeSemanticMemory: vi.fn(() => 1),
      updateSessionSummary: vi.fn(),
    };

    await expect(
      compactConversation({
        session: makeSession(),
        messages: [...small, makeMessage(4, 'user', 'fourth')],
        backend,
        promptRunner: { run: outage },
        config: { archiveBaseDir },
        retainRecentCount: 1,
      }),
    ).rejects.toThrow('Provider API error 502');

    expect(backend.updateSessionSummary).not.toHaveBeenCalled();
    expect(backend.storeSemanticMemory).not.toHaveBeenCalled();
    expect(backend.deleteMessagesByIds).not.toHaveBeenCalled();
    expect(
      fs.readdirSync(path.join(archiveBaseDir, 'session_compact')),
    ).toEqual([]);
  });

  // Three shrinking targets, then once more without what is oversized.
  test.each([
    ['every message fits a prompt', small, 3],
    ['one message is oversized', [...small, oversized], 4],
  ])('rejects when the model fails and %s', async (_label, messages, attempts) => {
    const { promptRunner, summary } = summarize(messages, outage);

    await expect(summary).rejects.toThrow('Provider API error 502');
    expect(promptRunner.run).toHaveBeenCalledTimes(attempts);
  });

  test('summarizes around an oversized message and names it', async () => {
    const { promptRunner, summary } = summarize(
      [...small, oversized],
      async (userPrompt) =>
        userPrompt.includes(oversized.content)
          ? outage()
          : makeStructuredSummary('small-only'),
    );

    const text = await summary;
    expect(text).toContain('small-only goals');
    expect(text).toContain(`id=${oversized.id}`);
    expect(promptRunner.run).toHaveBeenCalledTimes(4);
  });

  test('falls back to a placeholder summary when no message fits a prompt', async () => {
    const { promptRunner, summary } = summarize([oversized], outage);

    await expect(summary).resolves.toMatch(
      /^## Goals\n[\s\S]*\n## Key Context\n/,
    );
    // Nothing is left to retry without the oversized message.
    expect(promptRunner.run).toHaveBeenCalledTimes(3);
  });
});

describe('compaction summary limit', () => {
  test.each([
    ['ascii', 'a'.repeat(200)],
    ['surrogate pairs at the cut', '🏠'.repeat(200)],
  ])('keeps the truncation marker inside maxSummaryChars (%s)', async (_label, raw) => {
    const maxSummaryChars = 41;
    const summary = await summarizeWithFallback({
      session: makeSession(),
      promptRunner: { run: async () => raw },
      messages: [makeMessage(1, 'user', 'hello')],
      targetTokens: 10_000,
      stageKind: 'single',
      stageIndex: 0,
      stageTotal: 1,
      config: {
        keepRecentMessages: 3,
        compactRatio: 0.7,
        baseChunkRatio: 0.4,
        minChunkRatio: 0.15,
        safetyMargin: 1.2,
        maxSingleStageTokens: 50_000,
        minSummaryTokens: 1,
        maxSummaryTokens: 10_000,
        maxSummaryChars,
      },
    });
    expect(summary.length).toBeLessThanOrEqual(maxSummaryChars);
    expect(summary.endsWith('...[truncated]')).toBe(true);
    expect(summary).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/u);
  });
});
