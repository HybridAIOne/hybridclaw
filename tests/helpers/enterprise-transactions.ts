import { hash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { beforeEach, vi } from 'vitest';
import { PluginAdminRouteRegistry } from '../../src/plugins/plugin-admin-routes.js';
import type {
  HybridClawPluginDefinition,
  PluginAdminRouteDefinition,
  PluginToolDefinition,
} from '../../src/plugins/plugin-types.js';
import type { fetchPublicHttps } from '../../src/security/public-https-fetch.js';
import { useTempDir } from '../test-utils.js';
import {
  actorSha256,
  credentialFor,
  evidencePolicy,
} from './enterprise-evidence.js';

const temp = useTempDir();
const host = vi.hoisted(() => ({
  dir: '',
  stopped: false,
  get: vi.fn<typeof fetchPublicHttps>(),
  authorize: vi.fn<typeof fetchPublicHttps>(),
  post: vi.fn<typeof fetchPublicHttps>(),
}));
vi.mock('@hybridaione/hybridclaw/plugin-sdk', async () => ({
  ...(await import('../../src/channels/webhook-http.js')),
  get DATA_DIR() {
    return host.dir;
  },
  isGatewayReadOnly: () => host.stopped,
  fetchPublicHttps: (...args: Parameters<typeof fetchPublicHttps>) =>
    args[1]?.method === 'GET'
      ? host.get(...args)
      : String(args[0]).endsWith('/authorize')
        ? host.authorize(...args)
        : host.post(...args),
}));

const entrypoint = '../../plugins/enterprise-transactions/src/index.js';
const plugin: HybridClawPluginDefinition = (await import(entrypoint)).default;
const destination = {
  tenantId: 'tenant-a',
  origin: 'https://billing.example.com',
};
const servicePrincipalId = 'svc-a';
const session = {
  subject: 'user_a',
  tenantId: destination.tenantId,
  individual: true,
  mfa: true,
  explicitAction: true,
};
const credential = JSON.stringify({
  ...destination,
  servicePrincipalId,
  token: 'test-key',
});
const line = { description: 'Service', quantity: 2, unitPriceMinor: 500 };
const invoice = {
  sourceDocumentId: 'order-1',
  customerId: 'customer-1',
  currency: 'EUR',
  issueDate: '2026-12-01',
  dueDate: '2026-12-31',
  lines: [line],
  totalMinor: 1000,
};
const receipt = {
  draftId: 'draft-1',
  status: 'draft',
  version: 'v1',
  ignored: 'sensitive detail',
};

function grant(
  overrides: Record<string, unknown> = {},
): typeof fetchPublicHttps {
  return async (_url, options) =>
    Response.json({
      ...JSON.parse(String(options?.body)),
      allowed: true,
      servicePrincipalId,
      principalType: 'service',
      serviceRole: 'invoice-drafter',
      humanRole: 'invoice-operator',
      sourceVersion: 'v1',
      mode: 'draft',
      ...overrides,
    });
}

function draftResponse(
  options: Parameters<typeof fetchPublicHttps>[1],
  data: unknown = receipt,
  status = 201,
) {
  const { tenantId, delegation, approvalDigest } = JSON.parse(
    String(options?.body),
  );
  return Response.json(
    data ? { tenantId, delegation, approvalDigest, ...data } : data,
    { status },
  );
}

const owner = 'reviewer-a';
function installTable(tenantId: string, revision = 'v1') {
  const table = {
    schemaVersion: 1,
    revision,
    tenantId,
    rows: ['EUR', 'USD'].map((currency) => ({
      currency,
      maxTotalMinor: 1000,
      maxTermDays: 30,
    })),
  };
  const raw = JSON.stringify(table, null, 2) + '\n';
  writeFileSync(path.join(host.dir, 'enterprise-invoice-rules.json'), raw);
  return hash('sha256', raw);
}

export function period() {
  return {
    tenantId: destination.tenantId,
    issueDate: invoice.issueDate,
    version: 'p1',
    checkedAt: Date.now(),
    open: true,
    frozen: false,
  };
}

beforeEach(() => {
  host.stopped = false;
  host.get.mockReset().mockImplementation(async () => Response.json(period()));

  host.authorize.mockReset().mockImplementation(grant());
  host.dir = temp();
  host.post
    .mockReset()
    .mockImplementation(async (_url, options) => draftResponse(options));
});

function load(
  config: Record<string, unknown> = {},
  secret = credential,
  hostedSession: typeof session | null = session,
) {
  const routes = new PluginAdminRouteRegistry();
  const tools: PluginToolDefinition[] = [];
  const getCredential = vi.fn((name: string) => credentialFor(name, secret));
  plugin.register({
    registerService: vi.fn(),
    registerCliCommand: vi.fn(),
    pluginConfig: {
      ...evidencePolicy,
      ...destination,
      servicePrincipalId,
      humanIds: ['user_a', 'user_b'],
      writesEnabled: true,
      dailyLimits: {
        EUR: { amountMinor: 10000, writes: 10 },
        USD: { amountMinor: 10000, writes: 10 },
      },
      maxConcurrent: 4,
      writesPerMinute: 10,

      reviewOwner: owner,
      rulesSha256:
        config.rulesSha256 ??
        installTable(String(config.tenantId ?? destination.tenantId)),
      ...config,
    },
    getCredential,
    registerTool: (tool: PluginToolDefinition) => tools.push(tool),
    registerAdminRoute: (route: PluginAdminRouteDefinition) =>
      routes.register(plugin.id, route),
  } as unknown as Parameters<HybridClawPluginDefinition['register']>[0]);
  async function request(
    method: string,
    action: string,
    value: unknown,
    contentType = 'application/json',
  ) {
    const url = new URL(
      `https://gateway.example.com/api/admin/enterprise-transactions/${action}`,
    );
    const match = routes.match(method, url.pathname);
    if (match?.kind !== 'route') throw new Error('Missing route');
    const req = Object.assign(
      Readable.from([Buffer.from(JSON.stringify(value))]),
      { headers: { 'content-type': contentType } },
    );
    const res = { statusCode: 0, setHeader: vi.fn(), end: vi.fn() };
    await match.entry.route.handler({
      req,
      res,
      url,
      params: match.params,
      actorSha256,
      hostedSession:
        action.startsWith('exceptions') && hostedSession === session
          ? {
              ...session,
              subject: owner,
              tenantId: config.tenantId ?? destination.tenantId,
            }
          : hostedSession,
    } as unknown as Parameters<PluginAdminRouteDefinition['handler']>[0]);
    return {
      status: res.statusCode,
      body: JSON.parse(res.end.mock.calls[0][0]),
    };
  }
  const post = (action: string, value: unknown, contentType?: string) =>
    request('POST', action, value, contentType);
  const get = (action: string) => request('GET', action, null);
  const cases = async (query = '') =>
    (await get('exceptions' + query)).body.cases;
  async function reviewed(raw = invoice) {
    const { body } = await post('preview', raw);
    return { invoice: raw, approvalDigest: body.approvalDigest };
  }
  return { tools, routes, post, get, cases, reviewed, getCredential };
}

export {
  credential,
  destination,
  draftResponse,
  grant,
  host,
  installTable,
  invoice,
  line,
  load,
  owner,
  receipt,
  servicePrincipalId,
  session,
};
