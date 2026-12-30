import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import {
  isAsExpression,
  isCallExpression,
  isPropertyAccessExpression,
  isTypeAssertion,
  type Node,
} from 'typescript/ast';
import { API } from 'typescript/sync';
import { afterAll, expect, test } from 'vitest';
import { createHttpDriver, makeRequest } from './helpers/gateway-http.ts';

const tsApi = new API();
afterAll(() => tsApi.close());

test('dispatches synchronously and records streamed bytes before and after end', async () => {
  const request = makeRequest({ url: '/stream', remoteAddress: '192.0.2.1' });
  const send = createHttpDriver((req, res) => {
    expect(req).toBeInstanceOf(IncomingMessage);
    expect(res).toBeInstanceOf(ServerResponse);
    expect(res.req).toBe(req);
    expect(res.socket).toBe(req.socket);
    expect(req.socket.remoteAddress).toBe('192.0.2.1');
    res.setHeader('Set-Cookie', ['a=1', 'b=2']);
    res.writeHead(201, { 'Content-Type': 'text/plain' });
    res.write('part ');
    res.write(Buffer.from([0xe2, 0x82]));
  });

  const res = send(request);
  expect(res.headersSent).toBe(true);
  expect(res.statusCode).toBe(201);
  expect(res.getHeader('set-cookie')).toEqual(['a=1', 'b=2']);
  expect(res.getHeader('content-type')).toBe('text/plain');
  expect(res.writableEnded).toBe(false);
  expect(res.chunks).toEqual([Buffer.from('part '), Buffer.from([0xe2, 0x82])]);
  const closed = once(res, 'close');
  res.end(Buffer.from([0xac]));
  expect(res.writableEnded).toBe(true);
  expect(res.body).toBe('part €');
  await closed;
});

test('delivers the request body and end event without aborting', async () => {
  const req = makeRequest({
    method: 'POST',
    url: '/',
    body: { ok: true },
    noAuth: true,
  });
  const send = createHttpDriver((request, response) => {
    expect(request.headers.authorization).toBeUndefined();
    request.pipe(response);
  });
  const res = send(req);
  await once(res, 'finish');
  expect(req.readableEnded).toBe(true);
  expect(req.aborted).toBe(false);
  expect(res.body).toBe('{"ok":true}');
});

test('a rejected upload can finish after the body reader exits early', async () => {
  const req = makeRequest({ url: '/', method: 'POST', body: 'oversized' });
  const send = createHttpDriver(async (request, response) => {
    for await (const chunk of request) {
      if (chunk.length > 1) break;
    }
    response.writeHead(413).end();
  });
  const res = send(req);
  await once(res, 'close');
  expect(res.statusCode).toBe(413);
  expect(res.writableEnded).toBe(true);
});

test('aborting an unread request closes the in-flight response', async () => {
  const req = makeRequest({ url: '/' });
  const send = createHttpDriver((_req, res) => res.write('partial'));
  const res = send(req);
  const aborted = once(req, 'aborted');
  const closed = once(res, 'close');
  req.destroy();
  await Promise.all([aborted, closed]);
  expect(res.writableEnded).toBe(false);
  expect(res.body).toBe('partial');
});

test.each(['gateway-http-server.test.ts', 'helpers/gateway-http.ts'])(
  'keeps type assertions out of the HTTP listener path in %s',
  (file) => {
    const parsed = tsApi.createSourceFile(
      file,
      readFileSync(new URL(file, import.meta.url), 'utf8'),
    );
    const source = parsed.sourceFile;
    const lines: number[] = [];
    function visit(node: Node, inDriver: boolean) {
      if (
        inDriver &&
        (isAsExpression(node) || isTypeAssertion(node))
      ) {
        lines.push(
          source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        );
      }
      const handler =
        isCallExpression(node) &&
        isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'handler';
      node.forEachChild((child) => visit(child, inDriver || handler));
    }
    try {
      visit(source, file.startsWith('helpers/'));
    } finally {
      parsed.dispose();
    }
    expect(lines).toEqual([]);
  },
);
