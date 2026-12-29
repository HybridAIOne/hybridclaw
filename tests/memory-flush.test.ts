import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  memoryFlushExcerpts,
  verifiedMemoryFlush,
} from '../src/session/memory-flush.js';
import type { ContainerOutput } from '../src/types/container.js';
import type { ToolExecution } from '../src/types/execution.js';
import type { StoredMessage } from '../src/types/session.js';
import { appendWithMemoryTool } from './helpers/memory-tool-append.js';
import { useTempDir } from './test-utils.js';

function message(role: string, content: string): StoredMessage {
  return {
    id: 1,
    session_id: 'test',
    user_id: 'user',
    username: null,
    role,
    content,
    created_at: '2026-01-01',
  };
}
const failure =
  '[This turn ended with an error before a reply was produced: Provider API error 429]';
const note = 'memory/2026-01-01.md';
const makeWorkspace = useTempDir('memory-flush-');
// What a real append leaves behind: the tool's execution and the note on disk.
async function append(content = 'Prefer primary sources.', existing = '') {
  const workspace = makeWorkspace();
  const filePath = path.join(workspace, note);
  if (existing) {
    fs.mkdirSync(path.dirname(filePath));
    fs.writeFileSync(filePath, existing);
  }
  const tool = await appendWithMemoryTool(workspace, note, content);
  return { tool, after: fs.readFileSync(filePath, 'utf8') };
}
function output(
  tools: ToolExecution[] = [],
  result = 'Saved.',
): ContainerOutput {
  return {
    status: 'success',
    result,
    toolsUsed: tools.map((tool) => tool.name),
    toolExecutions: tools,
  };
}

test('retry-heavy histories retain one complete profile and the later successful reply', () => {
  const profile = `Selection profile:\n${'Choose technical history and archives.\n'.repeat(80)}Required output: title, date, source and link.`;
  const history = Array.from({ length: 100 }, () => [
    message('user', profile),
    message('assistant', failure),
  ]).flat();
  history.push(message('assistant', 'Completed research.'));
  const excerpts = memoryFlushExcerpts(history, 4, 8000);
  expect(excerpts).toHaveLength(1);
  expect(excerpts[0]).toContain(profile);
  expect(excerpts[0].split(profile)).toHaveLength(2);
  expect(excerpts[0]).toContain('Completed research.');
  expect(excerpts[0]).not.toContain('429');
});

test('complete distinct messages survive both excerpt budgets in chronological order', () => {
  const records = ['first', 'second', 'third', 'fourth'].map((text) =>
    message('user', text),
  );
  const excerpts = memoryFlushExcerpts(records, 2, 30);
  expect(
    excerpts.every(
      (text) => text.length <= 30 && text.split('[USER]').length <= 3,
    ),
  ).toBe(true);
  expect(excerpts.join('\n\n')).toBe(
    records.map((record) => `[USER] ${record.content}`).join('\n\n'),
  );
});

test('oversized instructions retain every character across batches', () => {
  const profile = 'Preferences: ' + 'x'.repeat(300) + '\nRequired ending.';
  const excerpts = memoryFlushExcerpts([message('user', profile)], 2, 80);
  expect(excerpts.every((text) => text.length <= 80)).toBe(true);
  expect(excerpts.join('')).toBe(`[USER] ${profile}`);
});

test('failed turns retain tool effects and successful repeated instructions stay in history', () => {
  const excerpts = memoryFlushExcerpts(
    [
      message('user', 'Weekly brief.'),
      message(
        'assistant',
        `${failure}\nTool calls that already ran:\n- memory: completed`,
      ),
      message('user', 'Weekly brief.'),
      message('assistant', failure),
      message('user', 'Weekly brief.'),
      message('assistant', 'Done.'),
    ],
    80,
    8000,
  );
  expect(excerpts[0]).toContain('- memory: completed');
  expect(excerpts[0].split('Weekly brief.')).toHaveLength(3);
  expect(excerpts[0]).toContain('Done.');
});

test.each([
  ['an empty note', ''],
  ['an existing note', 'Existing.\n'],
])(
  'the memory tool’s own append to %s is a verified flush',
  async (_label, existing) => {
    const { tool, after } = await append('Prefer primary sources.', existing);
    expect(tool.isError).toBe(false);
    expect(after.endsWith('Prefer primary sources.\n')).toBe(true);
    expect(verifiedMemoryFlush(output([tool]), note, existing, after)).toBe(
      true,
    );
  },
);

test('only the capacity report may follow a daily append receipt', async () => {
  const { tool, after } = await append('Include maps 🗺️.');
  const receipt = tool.result.split('\n', 1)[0];
  const verify = (result: string) =>
    verifiedMemoryFlush(output([{ ...tool, result }]), note, '', after);
  expect(verify(receipt)).toBe(true);
  expect(verify(tool.result)).toBe(true);
  expect(verify(`${receipt}\nError: write failed`)).toBe(false);
  expect(verify(`${receipt}\nCapacity: invalid`)).toBe(false);
  expect(verify(`${tool.result}\nUnexpected output`)).toBe(false);
});

type FlushRun = (
  tool: ToolExecution,
) => ContainerOutput | Promise<ContainerOutput>;

test.each<[string, FlushRun, string, string]>([
  ['claim without a tool', () => output(), '', ''],
  ['tool result without a write', (tool) => output([tool]), '', ''],
  [
    'old content only',
    (tool) => output([tool]),
    'Prefer primary sources.\n',
    'Prefer primary sources.\n\nUnrelated.\n',
  ],
  ['unrelated disk change', (tool) => output([tool]), '', 'Unrelated.\n'],
  [
    'failed tool',
    (tool) => output([{ ...tool, isError: true }]),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'blocked tool',
    (tool) => output([{ ...tool, blocked: true }]),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'wrong note',
    (tool) =>
      output([{ ...tool, result: tool.result.replace(note, 'MEMORY.md') }]),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'receipt with more after the note path',
    (tool) =>
      output([{ ...tool, result: tool.result.replace(note, `${note}.bak`) }]),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'receipt for other content',
    (tool) =>
      output([{ ...tool, result: tool.result.replace(/\d+/, (n) => `${n}0`) }]),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'malformed arguments',
    (tool) => output([{ ...tool, arguments: '{' }]),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'overwrite',
    (tool) =>
      output([
        {
          ...tool,
          arguments: JSON.stringify({
            action: 'write',
            content: 'Prefer primary sources.',
          }),
        },
      ]),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'provider failure',
    (tool) => ({ ...output([tool]), status: 'error' as const }),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'lost prior content',
    (tool) => output([tool]),
    'Existing.\n',
    'Prefer primary sources.\n',
  ],
  [
    'partial save',
    async (tool) =>
      output([tool, (await append('Also include reviews.')).tool]),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'failed save plus skip',
    (tool) => output([{ ...tool, isError: true }], 'MEMORY_FLUSH_SKIPPED'),
    '',
    '',
  ],
  [
    'save plus skip',
    (tool) => output([tool], 'MEMORY_FLUSH_SKIPPED'),
    '',
    'Prefer primary sources.\n',
  ],
  [
    'blocked read plus skip',
    (tool) =>
      output(
        [
          {
            ...tool,
            arguments: JSON.stringify({ action: 'read' }),
            blocked: true,
          },
        ],
        'MEMORY_FLUSH_SKIPPED',
      ),
    '',
    '',
  ],
])('rejects %s', async (_label, run, before, after) => {
  const { tool } = await append();
  expect(verifiedMemoryFlush(await run(tool), note, before, after)).toBe(false);
});

test('an explicit skip with no write is a valid completed flush', () => {
  expect(
    verifiedMemoryFlush(
      output([], 'MEMORY_FLUSH_SKIPPED'),
      note,
      'Existing.\n',
      'Existing.\n',
    ),
  ).toBe(true);
  expect(
    verifiedMemoryFlush(output([], 'Nothing to save.'), note, '', ''),
  ).toBe(false);
});

test('oversized Unicode instructions keep complete code points in every batch', () => {
  const profile = '😀'.repeat(60);
  const excerpts = memoryFlushExcerpts([message('user', profile)], 2, 80);
  expect(excerpts.join('')).toBe(`[USER] ${profile}`);
  for (const excerpt of excerpts) {
    expect(excerpt.isWellFormed()).toBe(true);
  }
});

test('a skip cannot conceal a failed read', async () => {
  const failedRead = {
    ...(await append()).tool,
    arguments: JSON.stringify({ action: 'read' }),
    isError: true,
  };
  expect(
    verifiedMemoryFlush(
      output([failedRead], 'MEMORY_FLUSH_SKIPPED'),
      note,
      '',
      '',
    ),
  ).toBe(false);
});

test('a skip stays a skip when another writer changed the note meanwhile', async () => {
  const read = {
    ...(await append()).tool,
    arguments: JSON.stringify({ action: 'read' }),
  };
  expect(
    verifiedMemoryFlush(
      output([read], 'MEMORY_FLUSH_SKIPPED'),
      note,
      'Existing.\n',
      'Existing.\n\nWritten by another session.\n',
    ),
  ).toBe(true);
});

// The memory tool trims and lower-cases the action, and takes one that is
// not a string for a read.
test.each<[string, unknown]>([
  ['in upper case', 'READ'],
  ['with spaces around it', ' Read '],
  ['not a string', 5],
])(
  'a call whose action is %s is a read, as it is to the memory tool',
  async (_label, action) => {
    const { tool, after } = await append();
    const read = { ...tool, arguments: JSON.stringify({ action }) };
    expect(
      verifiedMemoryFlush(output([read], 'MEMORY_FLUSH_SKIPPED'), note, '', ''),
    ).toBe(true);
    // Beside the run's append it is no unverified write either.
    expect(verifiedMemoryFlush(output([read, tool]), note, '', after)).toBe(
      true,
    );
  },
);

test('a substring of unrelated new text is not a verified append', async () => {
  const { tool } = await append('primary sources');
  expect(
    verifiedMemoryFlush(
      output([tool]),
      note,
      '',
      'Prefer primary sources for research.\n',
    ),
  ).toBe(false);
});
