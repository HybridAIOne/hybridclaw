import { once } from 'node:events';
import type { RequestListener, Server } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { expect, onTestFinished, test, vi } from 'vitest';
import { cleanupGatewayRuntime } from './helpers/gateway-test-setup.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTempHome = useTempDir('hybridclaw-invalid-request-url-');
useCleanMocks({
  cleanup: cleanupGatewayRuntime,
  resetModules: true,
  unmock: ['node:http'],
  unstubAllEnvs: true,
});

const UPGRADE = 'Connection: Upgrade\r\nUpgrade: websocket\r\n';

test.each([
  [400, 'a request target', 'GET // HTTP/1.1\r\nHost: localhost\r\n'],
  [400, 'an upgrade', `GET // HTTP/1.1\r\nHost: localhost\r\n${UPGRADE}`],
  [400, 'an upgrade host', `GET / HTTP/1.1\r\nHost: a b\r\n${UPGRADE}`],
])('answers %i to %s that is not a URL', async (status, _name, head) => {
  const response = await sendRaw(head);
  expect(response).toMatch(new RegExp(`^HTTP/1\\.1 ${status} `));
});

test.each([
  ['http://127.0.0.1:', 'an invalid host', 'Host: a b\r\n'],
  ['http://127.0.0.1:', 'no host', ''],
  ['http://a.example/', 'a host with a query', 'Host: a.example?q=1\r\n'],
  [
    'http://a.example/',
    'an invalid proxy host',
    'Host: a.example\r\nX-Forwarded-Host: a b\r\n',
  ],
])('names %s in the agent card for %s', async (origin, _name, headers) => {
  const response = await sendRaw(
    `GET /.well-known/agent.json HTTP/1.0\r\n${headers}`,
  );
  expect(response).toMatch(/^HTTP\/1\.1 200 /);
  const card = JSON.parse(response.slice(response.indexOf('\r\n\r\n')));
  expect(card.url).toMatch(new RegExp(`^${origin}`));
});

async function sendRaw(head: string): Promise<string> {
  vi.resetModules();
  vi.stubEnv('HOME', makeTempHome());
  vi.stubEnv('HYBRIDCLAW_DISABLE_CONFIG_WATCHER', '1');
  let server: Server | undefined;
  vi.doMock('node:http', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:http')>();
    const createServer = (onRequest: RequestListener) => {
      const created = actual.createServer(onRequest);
      const listen = created.listen.bind(created);
      created.listen = () => listen(0, '127.0.0.1');
      server = created;
      return created;
    };
    return { ...actual, default: { ...actual, createServer }, createServer };
  });
  const { startGatewayHttpServer } = await import(
    '../src/gateway/gateway-http-server.js'
  );
  const gateway = startGatewayHttpServer();
  if (!server) throw new Error('Gateway HTTP server did not start.');
  const started = server;
  onTestFinished(() => {
    gateway.broadcastShutdown();
    started.close();
  });
  if (!started.listening) await once(started, 'listening');

  const socket = net.connect((started.address() as AddressInfo).port);
  socket.end(`${head}\r\n`);
  return text(socket);
}
