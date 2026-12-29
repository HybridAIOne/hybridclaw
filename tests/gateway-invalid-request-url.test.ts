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
  ['a request', 'GET // HTTP/1.1\r\nHost: localhost\r\n'],
  ['an upgrade', `GET // HTTP/1.1\r\nHost: localhost\r\n${UPGRADE}`],
  ['an upgrade host', `GET / HTTP/1.1\r\nHost: a b\r\n${UPGRADE}`],
])('answers 400 to %s that is not a URL', async (_name, head) => {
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
  startGatewayHttpServer();
  if (!server) throw new Error('Gateway HTTP server did not start.');
  const started = server;
  onTestFinished(() => void started.close());
  if (!started.listening) await once(started, 'listening');

  const socket = net.connect((started.address() as AddressInfo).port);
  socket.end(`${head}\r\n`);
  expect(await text(socket)).toMatch(/^HTTP\/1\.1 400 /);
});
