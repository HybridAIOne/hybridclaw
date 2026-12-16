import {
  IncomingMessage,
  type RequestListener,
  ServerResponse,
} from 'node:http';
import { Socket } from 'node:net';
import { isRecord } from '../../src/utils/type-guards.js';

export const DEFAULT_TEST_GATEWAY_API_TOKEN = 'gateway-token';

// ServerResponse owns the HTTP lifecycle. Only the transport is a sink.
class TestSocket extends Socket {
  constructor(override readonly remoteAddress: string) {
    super();
  }

  // Route corked batches through the same sink instead of Socket's native writev.
  override _writev = undefined;

  override _write(
    _chunk: unknown,
    _encoding: BufferEncoding,
    done: () => void,
  ) {
    done();
  }
}

function bytes(chunk: string | Uint8Array, encoding: BufferEncoding = 'utf8') {
  return typeof chunk === 'string'
    ? Buffer.from(chunk, encoding)
    : Buffer.from(chunk);
}

export function makeRequest(params: {
  method?: string;
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
  remoteAddress?: string;
  noAuth?: boolean;
}) {
  const req = new IncomingMessage(
    new TestSocket(params.remoteAddress || '127.0.0.1'),
  );
  req.method = params.method || 'GET';
  req.url = params.url;
  req.headers = {
    ...(params.noAuth
      ? {}
      : { authorization: `Bearer ${DEFAULT_TEST_GATEWAY_API_TOKEN}` }),
    ...params.headers,
  };
  const { body } = params;
  if (body !== undefined) {
    req.push(
      bytes(
        Buffer.isBuffer(body) || typeof body === 'string'
          ? body
          : JSON.stringify(body),
      ),
    );
  }
  req.complete = true;
  req.push(null);
  return req;
}

type WriteCallback = (error?: Error | null) => void;

export class TestResponse extends ServerResponse {
  readonly chunks: Buffer[] = [];

  constructor(req: IncomingMessage) {
    super(req);
    // Exiting the request's async iterator early can detach req.socket.
    const { socket } = req;
    this.assignSocket(socket);
    // One exchange per socket. Using setHeader also keeps writeHead fields
    // available through Node's case-insensitive getHeader after the write.
    this.setHeader('Connection', 'close');
    this.once('finish', () => socket.destroy());
  }

  get body() {
    return Buffer.concat(this.chunks).toString();
  }

  override write(
    chunk: string | Uint8Array,
    encoding: BufferEncoding | WriteCallback = 'utf8',
    callback?: WriteCallback,
  ): boolean {
    if (typeof encoding === 'function')
      return this.write(chunk, 'utf8', encoding);
    this.chunks.push(bytes(chunk, encoding));
    return super.write(chunk, encoding, callback);
  }

  override end(
    chunk?: string | Uint8Array | (() => void),
    encoding: BufferEncoding | (() => void) = 'utf8',
    callback?: () => void,
  ): this {
    if (typeof chunk === 'function') return super.end(chunk);
    if (typeof encoding === 'function')
      return this.end(chunk, 'utf8', encoding);
    if (chunk != null) {
      this.chunks.push(bytes(chunk, encoding));
    }
    return super.end(chunk, encoding, callback);
  }
}

export function createHttpDriver(listener: RequestListener) {
  return (req: IncomingMessage) => {
    const res = new TestResponse(req);
    listener(req, res);
    return res;
  };
}

export async function readAgentRoster(includePersonal = false) {
  const { handleAgentRoster } = await import('../../src/gateway/agent-roster.js');
  const url = new URL('https://gateway.example/api/admin/agents?view=roster');
  url.searchParams.set('nonce', '0123456789abcdef0123456789abcdef');
  if (includePersonal) url.searchParams.set('includePersonal', '1');
  const res = new TestResponse(makeRequest({ url: url.href }));
  await handleAgentRoster(res, url, true);
  const roster: unknown = JSON.parse(res.body);
  if (
    !isRecord(roster) ||
    !Array.isArray(roster.local) ||
    !Array.isArray(roster.remote)
  ) {
    throw new Error('Invalid gateway roster response');
  }
  const local = roster.local.map((row: unknown) => {
    if (
      !isRecord(row) ||
      typeof row.id !== 'string' ||
      typeof row.selectable !== 'boolean'
    ) {
      throw new Error('Invalid local roster entry');
    }
    return row;
  });
  return { local, remote: roster.remote };
}
