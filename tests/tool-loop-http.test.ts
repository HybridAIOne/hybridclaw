import { expect, test } from 'vitest';
import {
  detectToolCallLoop,
  recordToolCallOutcome,
  type ToolCallHistoryEntry,
} from '../container/src/tool-loop-detection.js';

const ARGS = JSON.stringify({
  url: 'https://example.com/api/items',
  method: 'POST',
  json: { days: 1 },
});

const request = { name: 'http_request', arguments: ARGS };

function response(payload: unknown, date: number, bodyOnly = false): string {
  return JSON.stringify({
    ok: true,
    status: 200,
    headers: { date: String(date) },
    body: JSON.stringify(payload),
    ...(bodyOnly ? {} : { json: payload }),
  });
}

test.each([
  { bodyOnly: false, items: [] },
  { bodyOnly: true, items: [] },
  { bodyOnly: false, items: [{ id: 'item_a' }] },
  { bodyOnly: true, items: [{ id: 'item_a' }] },
])(
  'guards unchanged collections across changing headers and waits: %j',
  ({ bodyOnly, items }) => {
    const history: ToolCallHistoryEntry[] = [];
    for (let i = 0; i < 3; i++) {
      recordToolCallOutcome(history, {
        ...request,
        result: response({ items, total: items.length }, i, bodyOnly),
      });
      recordToolCallOutcome(history, {
        name: 'bash',
        arguments: '{"command":"sleep 2"}',
        result: '',
      });
    }
    expect(detectToolCallLoop(history, 'http_request', ARGS)).toMatchObject({
      stuck: true,
      detector: 'generic_repeat',
      count: 4,
    });
    const blocked = detectToolCallLoop(history, 'http_request', ARGS);
    if (blocked.stuck) {
      recordToolCallOutcome(history, {
        ...request,
        result: blocked.message,
        isError: true,
        blocked: true,
      });
    }
    expect(detectToolCallLoop(history, 'http_request', ARGS).stuck).toBe(true);
    expect(
      detectToolCallLoop(history, 'http_request', ARGS.replace('1', '7')),
    ).toEqual({ stuck: false });
  },
);

test.each([{ status: 'pending' }, { items: [], status: 'running' }, null])(
  'does not guard asynchronous status payloads: %j',
  (payload) => {
    const history: ToolCallHistoryEntry[] = [];
    for (let i = 0; i < 6; i++) {
      recordToolCallOutcome(history, {
        ...request,
        result: response(payload, i),
      });
    }
    expect(detectToolCallLoop(history, 'http_request', ARGS)).toEqual({
      stuck: false,
    });
  },
);

test('new data and errors break the collection streak', () => {
  const history: ToolCallHistoryEntry[] = [];
  for (let i = 0; i < 3; i++) {
    recordToolCallOutcome(history, { ...request, result: response([], i) });
  }
  recordToolCallOutcome(history, {
    ...request,
    result: 'Error: HTTP 503',
    isError: true,
  });
  expect(detectToolCallLoop(history, 'http_request', ARGS)).toEqual({
    stuck: false,
  });
  recordToolCallOutcome(history, { ...request, result: response([], 4) });
  expect(detectToolCallLoop(history, 'http_request', ARGS)).toEqual({
    stuck: false,
  });
  recordToolCallOutcome(history, {
    ...request,
    result: response([{ id: 'item_a' }], 5),
  });
  expect(detectToolCallLoop(history, 'http_request', ARGS)).toEqual({
    stuck: false,
  });
});

test('changing records remain progress even when the collection size stays fixed', () => {
  const history: ToolCallHistoryEntry[] = [];
  for (let i = 0; i < 6; i++) {
    recordToolCallOutcome(history, {
      ...request,
      result: response({ items: [{ id: `item_${i}` }], total: 1 }, i),
    });
    expect(detectToolCallLoop(history, 'http_request', ARGS)).toEqual({
      stuck: false,
    });
  }
});

test.each([{ items: [] }, { items: [{ id: 'item_a' }] }])(
  'a different HTTP operation permits a fresh collection read: %j',
  ({ items }) => {
    const history: ToolCallHistoryEntry[] = [];
    for (let i = 0; i < 3; i++) {
      recordToolCallOutcome(history, {
        ...request,
        result: response(items, i),
      });
    }
    expect(detectToolCallLoop(history, 'http_request', ARGS).stuck).toBe(true);
    recordToolCallOutcome(history, {
      name: 'http_request',
      arguments: JSON.stringify({
        url: 'https://example.com/api/requests',
        method: 'POST',
      }),
      result: response({ id: 'request_a' }, 4),
    });
    expect(detectToolCallLoop(history, 'http_request', ARGS)).toEqual({
      stuck: false,
    });
  },
);

test.each([
  'not JSON',
  JSON.stringify({ ok: false, status: 503, json: { items: [] } }),
  JSON.stringify({ ok: true, status: 200, body: 'not JSON' }),
])(
  'does not classify malformed or unsuccessful responses as empty: %s',
  (output) => {
    const history: ToolCallHistoryEntry[] = [];
    for (let i = 0; i < 4; i++) {
      recordToolCallOutcome(history, { ...request, result: output });
    }
    expect(detectToolCallLoop(history, 'http_request', ARGS)).toEqual({
      stuck: false,
    });
  },
);
