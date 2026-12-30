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

const AGENT_CARD = 'GET /.well-known/agent.json HTTP/1.1\r\n';

test.each([
  [400, 'a request target', 'GET // HTTP/1.1\r\nHost: localhost\r\n'],
  [400, 'an upgrade', `GET // HTTP/1.1\r\nHost: localhost\r\n${UPGRADE}`],
  [400, 'an upgrade host', `GET / HTTP/1.1\r\nHost: a b\r\n${UPGRADE}`],
  [200, 'a host', `${AGENT_CARD}Host: a b\r\n`],
  [200, 'a missing host', 'GET /.well-known/agent.json HTTP/1.0\r\n'],
  [200, 'a proxy host', `${AGENT_CARD}Host: a.example\r\nX-Forwarded-Host: a b\r\n`],
])('answers %i to %s that is not a URL', async (status, _name, head) => {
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
  const response = await text(socket);
  expect(response).toMatch(new RegExp(`^HTTP/1\\.1 ${status} `));
  expect(response).not.toContain('undefined');
});
