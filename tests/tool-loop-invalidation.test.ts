import { expect, test } from 'vitest';
import {
  detectToolCallLoop,
  recordToolCallOutcome,
  type ToolCallHistoryEntry,
} from '../container/src/tool-loop-detection.js';

const readArgs = JSON.stringify({ path: 'record.txt' });
const read = { name: 'read', arguments: readArgs };

function repeatedReads(): ToolCallHistoryEntry[] {
  const history: ToolCallHistoryEntry[] = [];
  for (let i = 0; i < 3; i++) {
    recordToolCallOutcome(history, { ...read, result: 'before' });
  }
  expect(detectToolCallLoop(history, 'read', readArgs).stuck).toBe(true);
  return history;
}

test.each([false, true])(
  'an executed possible write invalidates prior discovery evidence (error=%s)',
  (isError) => {
    const history = repeatedReads();
    recordToolCallOutcome(history, {
      name: 'edit',
      arguments: '{}',
      result: 'changed',
      isError,
      writeIntent: true,
    });
    expect(detectToolCallLoop(history, 'read', readArgs).stuck).toBe(false);
    for (let i = 0; i < 3; i++) {
      recordToolCallOutcome(history, { ...read, result: 'after' });
    }
    expect(detectToolCallLoop(history, 'read', readArgs).stuck).toBe(true);
  },
);

test.each([
  {
    name: 'bash',
    result: 'denied',
    isError: true,
    blocked: true,
    writeIntent: true,
  },
  { name: 'web_search', result: 'read-only result' },
])('a non-mutating $name outcome retains the loop evidence', (outcome) => {
  const history = repeatedReads();
  recordToolCallOutcome(history, { ...outcome, arguments: '{}' });
  expect(detectToolCallLoop(history, 'read', readArgs).stuck).toBe(true);
});

test.each(['glob', 'grep'])(
  '%s compares matching arguments and stops only after two unchanged results',
  (name) => {
    const history: ToolCallHistoryEntry[] = [];
    const args = JSON.stringify({ pattern: 'status' });
    const search = { name, arguments: args };
    recordToolCallOutcome(history, { ...search, result: 'before' });
    recordToolCallOutcome(history, { ...search, result: 'after' });
    expect(detectToolCallLoop(history, name, args).stuck).toBe(false);
    recordToolCallOutcome(history, { ...search, result: 'after' });
    expect(detectToolCallLoop(history, name, args)).toMatchObject({
      stuck: true,
      count: 3,
    });
    const other = JSON.stringify({ pattern: 'summary' });
    expect(detectToolCallLoop(history, name, other).stuck).toBe(false);

    recordToolCallOutcome(history, {
      ...search,
      result: 'Permission denied',
      isError: true,
      blocked: true,
    });
    expect(history).toHaveLength(3);
    expect(detectToolCallLoop(history, name, args).stuck).toBe(true);

    recordToolCallOutcome(history, {
      name: 'bash',
      arguments: '{}',
      result: 'changed',
      writeIntent: true,
    });
    expect(detectToolCallLoop(history, name, args).stuck).toBe(false);
  },
);

test.each([false, true])(
  'HTTP collection evidence changes only after executed possible writes (changed=%s)',
  (changed) => {
    const history: ToolCallHistoryEntry[] = [];
    const args = JSON.stringify({ url: 'https://example.com/items' });
    for (let i = 0; i < 3; i++)
      recordToolCallOutcome(history, {
        name: 'http_request',
        arguments: args,
        result: JSON.stringify({ ok: true, json: { items: [] } }),
      });
    expect(detectToolCallLoop(history, 'http_request', args).stuck).toBe(true);
    recordToolCallOutcome(history, {
      name: 'bash',
      arguments: '{}',
      result: changed ? 'State may have changed.' : 'Blocked.',
      isError: !changed,
      writeIntent: true,
      blocked: !changed,
    });
    expect(detectToolCallLoop(history, 'http_request', args).stuck).toBe(
      !changed,
    );
  },
);
