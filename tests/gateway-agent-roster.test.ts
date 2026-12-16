import { once } from 'node:events';
import http from 'node:http';
import { expect, test, vi } from 'vitest';
import {
  createHttpDriver,
  DEFAULT_TEST_GATEWAY_API_TOKEN,
  makeRequest,
} from './helpers/gateway-http.js';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-agent-roster-',
  envVars: ['WEB_API_TOKEN'],
});

test('only the master can reconcile hidden ids, with a fresh request nonce', async () => {
  setupHome({ WEB_API_TOKEN: DEFAULT_TEST_GATEWAY_API_TOKEN });
  const { startGatewayHttpServer } = await import('../src/gateway/gateway-http-server.js');
  const { createApiToken } = await import('../src/security/api-tokens.js');
  const { createGatewayAdminAgent, updateGatewayAdminAgent } = await import('../src/gateway/gateway-service.js');
  const { token } = createApiToken({
    label: 'reader',
    claims: { actions: ['admin.agents.read'] },
  });
  createGatewayAdminAgent({ id: 'hidden', name: 'Hidden Name' });
  updateGatewayAdminAgent('hidden', { archived: true });

  const listen = vi.spyOn(http.Server.prototype, 'listen').mockReturnThis();
  startGatewayHttpServer();
  const server = listen.mock.contexts[0];
  if (!(server instanceof http.Server)) throw new Error('Missing HTTP server');
  const send = createHttpDriver((req, res) => server.emit('request', req, res));
  async function get(options: Parameters<typeof makeRequest>[0]) {
    const response = send(makeRequest({ remoteAddress: '203.0.113.10', ...options }));
    if (!response.writableFinished) await once(response, 'finish');
    return response;
  }

  const nonce = '1234567890abcdef1234567890abcdef';
  const url = `/api/admin/agents?view=roster&nonce=${nonce}`;
  const headers = { authorization: `Bearer ${token}` };
  expect((await get({ url, noAuth: true })).statusCode).toBe(401);
  expect((await get({ url: '/api/admin/agents', headers })).statusCode).toBe(200);
  expect((await get({ url, headers })).statusCode).toBe(403);
  expect((await get({ url: '/api/admin/agents?view=roster' })).statusCode).toBe(400);
  const response = await get({ url });
  expect(response.statusCode).toBe(200);
  expect(response.getHeader('cache-control')).toBe('no-store');
  expect(JSON.parse(response.body)).toEqual({
    nonce,
    complete: true,
    localCount: 2,
    local: [
      { id: 'main', name: 'Main Agent', selectable: true },
      { id: 'hidden', selectable: false },
    ],
    remote: [],
  });
});
