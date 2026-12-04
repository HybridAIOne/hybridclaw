import { expect, test, vi } from 'vitest';
import {
  type SignalReceiveEvent,
  streamSignalEvents,
} from '../src/channels/signal/api.js';
import { useCleanMocks } from './test-utils.js';

useCleanMocks({ unstubAllGlobals: true });

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

test('streamSignalEvents decodes multi-line, CRLF, filtered, and trailing SSE events', async () => {
  const fetchMock = vi.fn(async () =>
    streamResponse([
      ': keepalive\r\n\r\n',
      'event: receive\r\n',
      'data: {"envelope":{"source":"+10000000001",\r\n',
      'data: "timestamp":1,"dataMessage":{"timestamp":1,"message":"hi"}}}\r\n\r\n',
      'event: typing\n',
      'data: {"envelope":{"source":"+10000000002","timestamp":2}}\n\n',
      'event: message\n',
      'data: {"envelope":{"source":"+10000000003","timestamp":3}}\n\n',
      'data: {"envelope":{"source":"+10000000004","timestamp":4}}',
    ]),
  );
  vi.stubGlobal('fetch', fetchMock);

  const events: SignalReceiveEvent[] = [];
  const errors: unknown[] = [];
  const sub = streamSignalEvents({
    daemonUrl: 'http://127.0.0.1:8080',
    onEvent: (event) => events.push(event),
    onError: (error) => errors.push(error),
  });
  await sub.done;

  expect(errors).toEqual([]);
  expect(events.map((event) => event.envelope?.source)).toEqual([
    '+10000000001',
    '+10000000003',
    '+10000000004',
  ]);
  expect(events[0]?.envelope?.dataMessage?.message).toBe('hi');
});

test('streamSignalEvents forwards JSON parse errors and ignores empty data blocks', async () => {
  const fetchMock = vi.fn(async () =>
    streamResponse([
      'data:\n\n',
      'event: receive\ndata: {bad json\n\n',
      'data: {"envelope":{"source":"+10000000005","timestamp":5}}\n\n',
    ]),
  );
  vi.stubGlobal('fetch', fetchMock);

  const events: SignalReceiveEvent[] = [];
  const errors: unknown[] = [];
  const sub = streamSignalEvents({
    daemonUrl: 'http://127.0.0.1:8080',
    onEvent: (event) => events.push(event),
    onError: (error) => errors.push(error),
  });
  await sub.done;

  expect(errors).toHaveLength(1);
  expect(errors[0]).toBeInstanceOf(SyntaxError);
  expect(events.map((event) => event.envelope?.source)).toEqual([
    '+10000000005',
  ]);
});
