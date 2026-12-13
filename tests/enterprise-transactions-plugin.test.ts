import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { Readable } from 'node:stream';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { PluginAdminRouteRegistry } from '../src/plugins/plugin-admin-routes.js';
import { validatePluginConfig } from '../src/plugins/plugin-config-validation.js';
import type {
  HybridClawPluginDefinition,
  PluginAdminRouteDefinition,
  PluginToolDefinition,
} from '../src/plugins/plugin-types.js';
import { isAdminActionAllowed } from '../src/security/admin-rbac.js';
import { fetchPublicHttps } from '../src/security/public-https-fetch.js';
import { useTempDir } from './test-utils.js';

const temp = useTempDir();
const host = vi.hoisted(() => ({
  dir: '',
  stopped: false,
  get: vi.fn<typeof fetchPublicHttps>(),
  post: vi.fn<typeof fetchPublicHttps>(),
}));
vi.mock('@hybridaione/hybridclaw/plugin-sdk', async () => ({
  ...(await import('../src/channels/webhook-http.js')),
  get DATA_DIR() {
    return host.dir;
  },
  isGatewayReadOnly: () => host.stopped,
  fetchPublicHttps: (...args: Parameters<typeof fetchPublicHttps>) =>
    args[1]?.method === 'GET' ? host.get(...args) : host.post(...args),
}));

const entrypoint = '../plugins/enterprise-transactions/src/index.js';
const plugin: HybridClawPluginDefinition = (await import(entrypoint)).default;
const destination = {
  tenantId: 'tenant-a',
  origin: 'https://billing.example.com',
};
const credential = JSON.stringify({ ...destination, token: 'test-key' });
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

function period() {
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
  host.dir = temp();
  host.post
    .mockReset()
    .mockImplementation(async () => Response.json(receipt, { status: 201 }));
});

function load(config: Record<string, unknown> = {}, secret = credential) {
  const routes = new PluginAdminRouteRegistry();
  const tools: PluginToolDefinition[] = [];
  const getCredential = vi.fn(() => secret);
  plugin.register({
    pluginConfig: {
      ...destination,
      writesEnabled: true,
      dailyLimits: {
        EUR: { amountMinor: 10000, writes: 10 },
        USD: { amountMinor: 10000, writes: 10 },
      },
      maxConcurrent: 4,
      writesPerMinute: 10,
      ...config,
    },
    getCredential,
    registerTool: (tool: PluginToolDefinition) => tools.push(tool),
    registerAdminRoute: (route: PluginAdminRouteDefinition) =>
      routes.register(plugin.id, route),
  } as unknown as Parameters<HybridClawPluginDefinition['register']>[0]);
  async function post(
    action: string,
    value: unknown,
    contentType = 'application/json',
  ) {
    const match = routes.match(
      'POST',
      `/api/admin/enterprise-transactions/${action}`,
    );
    if (match?.kind !== 'route') throw new Error('Missing route');
    const req = Object.assign(
      Readable.from([Buffer.from(JSON.stringify(value))]),
      { headers: { 'content-type': contentType } },
    );
    const res = { statusCode: 0, setHeader: vi.fn(), end: vi.fn() };
    await match.entry.route.handler({ req, res } as unknown as Parameters<
      PluginAdminRouteDefinition['handler']
    >[0]);
    return {
      status: res.statusCode,
      body: JSON.parse(res.end.mock.calls[0][0]),
    };
  }
  async function reviewed(raw = invoice) {
    const { body } = await post('preview', raw);
    return { invoice: raw, approvalDigest: body.approvalDigest };
  }
  return { tools, routes, post, reviewed, getCredential };
}

test('the installed manifest retains per-currency budgets and keeps writes disabled by default', () => {
  const { configSchema } = parseYaml(
    fs.readFileSync(
      'plugins/enterprise-transactions/hybridclaw.plugin.yaml',
      'utf8',
    ),
  );
  const config = {
    dailyLimits: { EUR: { amountMinor: 10000, writes: 4 } },
    maxConcurrent: 2,
    writesPerMinute: 4,
  };
  expect(validatePluginConfig(configSchema, config)).toEqual({
    ...config,
    writesEnabled: false,
  });
  expect(() =>
    validatePluginConfig(configSchema, { ...config, maxConcurrent: 0 }),
  ).toThrow();
});

test('only an admin approval route may submit a write', async () => {
  const { tools, routes, post, getCredential } = load();
  expect(tools.map((tool) => tool.name)).toEqual([
    'enterprise_invoice_preview',
  ]);
  const preview = tools[0].handler(invoice, {} as never);
  expect(preview).toMatchObject({ lines: [{ lineTotalMinor: 1000 }] });
  expect(() =>
    tools[0].handler({ ...invoice, approve: true }, {} as never),
  ).toThrow();
  for (const { route } of routes.snapshot()) {
    expect(route.rbacAction).toBe('admin.enterprise-transactions.approve');
    expect(
      isAdminActionAllowed({ role: 'admin.operator' }, route.rbacAction),
    ).toBe(false);
    expect(
      isAdminActionAllowed({ actions: ['agent.runtime'] }, route.rbacAction),
    ).toBe(false);
    expect(
      isAdminActionAllowed({ actions: [route.rbacAction] }, route.rbacAction),
    ).toBe(true);
  }
  const { body } = await post('preview', invoice);
  expect(body).toMatchObject({ ...destination, invoice: preview });
  await expect(post('approve', { invoice })).rejects.toMatchObject({
    statusCode: 409,
  });
  await expect(
    post('approve', {
      invoice,
      approvalDigest: body.approvalDigest,
      url: 'https://example.com',
    }),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect(host.post).not.toHaveBeenCalled();
  expect(getCredential).not.toHaveBeenCalled();
});

test.each([
  { sourceDocumentId: '' },
  { sourceDocumentId: ['id'] },
  { customerId: ' ' },
  { currency: 'ABC' },
  { issueDate: '2026-02-29' },
  { dueDate: '2026-11-30' },
  { lines: [] },
  { lines: Array(101).fill(line) },
  { lines: [{ ...line, quantity: 1.5 }] },
  { lines: [{ ...line, unitPriceMinor: '500' }] },
  { lines: [{ ...line, quantity: -2 }] },
  { lines: [{ ...line, description: '  ' }] },
  { lines: [{ ...line, description: 'A\u202eB' }] },
  { lines: [{ ...line, lineTotalMinor: 1000 }] },
  { lines: [{ ...line, unitPriceMinor: Number.MAX_SAFE_INTEGER }] },
  {
    lines: [
      line,
      { ...line, quantity: 1, unitPriceMinor: Number.MAX_SAFE_INTEGER },
    ],
  },
  { totalMinor: 999 },
  { totalMinor: '1000' },
  { idempotencyKey: 'caller' },
  { method: 'PUT' },
])('server rejects invalid draft %# before claiming', async (changes) => {
  const { post } = load();
  await expect(
    post('approve', {
      invoice: { ...invoice, ...changes },
      approvalDigest: 'ignored',
    }),
  ).rejects.toMatchObject({ statusCode: 400 });
  expect(host.post).not.toHaveBeenCalled();
});

test.each([
  'http://example.com',
  'https://user@example.com',
  'https://example.com/path',
  'https://example.com?q=1',
  'https://example.com#fragment',
])('rejects unsafe origin %s', async (origin) => {
  await expect(load({ origin }).reviewed()).rejects.toMatchObject({
    statusCode: 400,
  });
});

test('disabled, mismatched and malformed credentials fail closed without a claim', async () => {
  const body = await load().reviewed();
  for (const api of [
    load({ writesEnabled: undefined }),
    load({ writesEnabled: 'true' }),
    load({}, 'bad-secret'),
    load({}, ''),
    load({}, credential.replace('tenant-a', 'other')),
    load({}, credential.replace('billing', 'other')),
  ]) {
    await expect(api.post('approve', body)).rejects.toMatchObject({
      statusCode: 403,
    });
  }
  await expect(
    load().post('approve', body, 'text/plain'),
  ).rejects.toMatchObject({ statusCode: 415 });
  expect(host.post).not.toHaveBeenCalled();
  expect((await load().post('approve', body)).body.state).toBe('confirmed');
});

test('review binds tenant, origin and all content while the document key survives edits and key reordering', async () => {
  const { post, reviewed } = load();
  const original = await reviewed();
  const changed = { ...invoice, customerId: 'other' };
  const key = (await post('preview', invoice)).body.idempotencyKey;
  expect((await post('preview', changed)).body.idempotencyKey).toBe(key);
  expect(
    (await load({ tenantId: 'tenant-b' }).post('preview', invoice)).body
      .idempotencyKey,
  ).not.toBe(key);
  await expect(
    load({ tenantId: 'tenant-b' }).post('approve', original),
  ).rejects.toMatchObject({ statusCode: 409 });
  await expect(
    load({ origin: 'https://other.example.com' }).post('approve', original),
  ).rejects.toMatchObject({ statusCode: 409 });
  await expect(
    post('approve', { ...original, invoice: changed }),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect(host.post).not.toHaveBeenCalled();
  await post('approve', {
    ...original,
    invoice: Object.fromEntries(Object.entries(invoice).reverse()),
  });
  await expect(post('approve', await reviewed(changed))).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(host.post).toHaveBeenCalledOnce();
});

test('concurrent approvals claim once and replays return only the durable receipt', async () => {
  const { post, reviewed } = load();
  const body = await reviewed();
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  host.post.mockImplementationOnce(async () => {
    return pending;
  });
  const first = post('approve', body);
  await vi.waitFor(() => expect(host.post).toHaveBeenCalledOnce());
  const duplicate = await load().post('approve', body);
  finish(Response.json(receipt));
  const result = await first;
  const { idempotencyKey } = duplicate.body;
  expect(duplicate).toEqual({
    status: 409,
    body: { state: 'claimed', idempotencyKey },
  });
  expect(result).toEqual({
    status: 200,
    body: {
      state: 'confirmed',
      idempotencyKey,
      draftId: 'draft-1',
      version: 'v1',
    },
  });
  expect(await load().post('approve', body)).toEqual(result);
  expect(host.post).toHaveBeenCalledOnce();
  const [url, options] = host.post.mock.calls[0];
  expect(url).toBe('https://billing.example.com/v1/invoice-drafts');
  expect(options).toMatchObject({
    method: 'POST',
    headers: {
      Authorization: 'Bearer test-key',
      'Idempotency-Key': idempotencyKey,
      'If-Period-Version': 'p1',
    },
  });
  expect(JSON.parse(String(options?.body))).toEqual({
    tenantId: 'tenant-a',
    invoice: { ...invoice, lines: [{ ...line, lineTotalMinor: 1000 }] },
  });
});

test('lost response after remote commit is uncertain across reopen and never retried', async () => {
  let commits = 0;
  host.post.mockImplementation(async () => {
    commits++;
    throw new Error('private upstream details');
  });
  const body = await load().reviewed();
  const result = await load().post('approve', body);
  expect(result).toEqual({
    status: 409,
    body: { state: 'uncertain', idempotencyKey: expect.any(String) },
  });
  expect(await load().post('approve', body)).toEqual(result);
  expect(commits).toBe(1);
});

test.each([
  [302, receipt],
  [500, receipt],
  [202, receipt],
  [200, { ...receipt, status: 'sent' }],
  [200, { ...receipt, draftId: 'test-key' }],
  [201, { ...receipt, draftId: '<unsafe>' }],
  [200, { ...receipt, version: undefined }],
  [200, { ...receipt, version: 'test-key' }],
  [200, null],
] as const)(
  'untrusted receipt %# cannot confirm or leak details',
  async (status, data) => {
    host.post.mockResolvedValueOnce(Response.json(data, { status }));
    const body = await load().reviewed();
    const result = await load().post('approve', body);
    expect(result.body).toEqual({
      state: 'uncertain',
      idempotencyKey: expect.any(String),
    });
    expect(await load().post('approve', body)).toEqual(result);
    expect(host.post).toHaveBeenCalledOnce();
  },
);

test('real public HTTPS guard denies private origin before connecting', async () => {
  host.get.mockImplementationOnce(fetchPublicHttps);
  const api = load(
    { origin: 'https://127.0.0.1' },
    credential.replace('billing.example.com', '127.0.0.1'),
  );
  await expect(api.post('approve', await api.reviewed())).rejects.toMatchObject(
    { statusCode: 503 },
  );
  expect(host.post).not.toHaveBeenCalled();
});

test('failed receipt persistence leaves a blocking claim after reopening', async () => {
  host.post.mockImplementationOnce(async () => {
    const db = new DatabaseSync(
      path.join(host.dir, 'enterprise-transactions.sqlite'),
    );
    try {
      db.exec(
        "CREATE TRIGGER fail BEFORE UPDATE ON invoice_writes BEGIN SELECT RAISE(FAIL,'disk failure'); END",
      );
    } finally {
      db.close();
    }
    return Response.json(receipt);
  });
  const body = await load().reviewed();
  await expect(load().post('approve', body)).rejects.toMatchObject({
    statusCode: 503,
  });
  expect((await load().post('approve', body)).body.state).toBe('claimed');
  expect(host.post).toHaveBeenCalledOnce();
});

test.each([
  { open: false },
  { frozen: true },
  { frozen: undefined },
  { open: 'yes' },
  { tenantId: 'other' },
  { issueDate: '2026-01-01' },
  { version: '' },
  { checkedAt: 0 },
  { checkedAt: Number.MAX_SAFE_INTEGER },
  { checkedAt: 'today' },
])('period read fails closed without spending a claim %#', async (patch) => {
  const { post, reviewed } = load();
  const body = await reviewed();
  host.get.mockResolvedValueOnce(Response.json({ ...period(), ...patch }));
  await expect(post('approve', body)).rejects.toMatchObject({
    statusCode: 503,
  });
  expect(host.post).not.toHaveBeenCalled();
  expect((await post('approve', body)).body.state).toBe('confirmed');
});

test('temporary period failure and gateway stop during preflight prevent a write', async () => {
  const { post, reviewed } = load();
  const body = await reviewed();
  host.get.mockRejectedValueOnce(new Error('private upstream details'));
  await expect(post('approve', body)).rejects.toMatchObject({
    statusCode: 503,
  });
  host.get.mockImplementationOnce(async () => {
    host.stopped = true;
    return Response.json(period());
  });
  await expect(post('approve', body)).rejects.toMatchObject({
    statusCode: 503,
  });
  expect((await post('preview', invoice)).status).toBe(200);
  await expect(post('approve', body)).rejects.toMatchObject({
    statusCode: 503,
  });
  expect(host.get).toHaveBeenCalledTimes(2);
  expect(host.get).toHaveBeenCalledWith(
    'https://billing.example.com/v1/write-period?tenantId=tenant-a&issueDate=2026-12-01',
    expect.objectContaining({
      method: 'GET',
      headers: expect.objectContaining({ Authorization: 'Bearer test-key' }),
    }),
  );
  expect(host.post).not.toHaveBeenCalled();
});

test.each([
  { dailyLimits: undefined },
  { dailyLimits: { EUR: { amountMinor: 1000, writes: '1' } } },
  { maxConcurrent: 0 },
  { writesPerMinute: 1.5 },
])('missing or unsafe limits block dispatch %#', async (config) => {
  const { post, reviewed } = load(config);
  await expect(post('approve', await reviewed())).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(host.post).not.toHaveBeenCalled();
});

test.each([
  { amountMinor: 1000, writes: 2 },
  { amountMinor: 2000, writes: 1 },
])(
  'daily reservations serialize competing approvals by account and currency %#',
  async (limit) => {
    const config = { dailyLimits: { EUR: limit, USD: limit } };
    const first = load(config);
    const second = load(config);
    const a = await first.reviewed();
    const b = await second.reviewed({
      ...invoice,
      sourceDocumentId: 'order-2',
    });
    const results = await Promise.allSettled([
      first.post('approve', a),
      second.post('approve', b),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(results).toContainEqual(
      expect.objectContaining({
        status: 'rejected',
        reason: expect.objectContaining({ statusCode: 429 }),
      }),
    );
    expect(host.post).toHaveBeenCalledOnce();
    const usd = await first.reviewed({
      ...invoice,
      sourceDocumentId: 'order-usd',
      currency: 'USD',
    });
    expect((await second.post('approve', usd)).status).toBe(200);
    const other = load(
      { ...config, tenantId: 'tenant-b' },
      credential.replace('tenant-a', 'tenant-b'),
    );
    host.get.mockResolvedValueOnce(
      Response.json({ ...period(), tenantId: 'tenant-b' }),
    );
    expect((await other.post('approve', await other.reviewed())).status).toBe(
      200,
    );
  },
);

test('rolling rate survives reopening and the daily budget rolls over at UTC midnight', async () => {
  vi.useFakeTimers({
    toFake: ['Date'],
    now: Date.parse('2026-12-01T23:58:00Z'),
  });
  onTestFinished(() => vi.useRealTimers());
  const config = {
    dailyLimits: { EUR: { amountMinor: 2000, writes: 2 } },
    writesPerMinute: 1,
  };
  const { post, reviewed } = load(config);
  await post('approve', await reviewed());
  const next = await reviewed({ ...invoice, sourceDocumentId: 'order-2' });
  await expect(load(config).post('approve', next)).rejects.toMatchObject({
    statusCode: 429,
  });
  vi.setSystemTime(new Date('2026-12-01T23:59:00Z'));
  expect((await load(config).post('approve', next)).status).toBe(200);
  vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
  expect(
    (
      await post(
        'approve',
        await reviewed({ ...invoice, sourceDocumentId: 'order-3' }),
      )
    ).status,
  ).toBe(200);
});

test('pending and uncertain writes keep target slots across connections', async () => {
  const config = { maxConcurrent: 1 };
  const { post, reviewed } = load(config);
  let finish!: (value: Response) => void;
  host.post.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  const first = post('approve', await reviewed());
  await vi.waitFor(() => expect(host.post).toHaveBeenCalledOnce());
  const next = await reviewed({
    ...invoice,
    sourceDocumentId: 'order-2',
    currency: 'USD',
  });
  await expect(load(config).post('approve', next)).rejects.toMatchObject({
    statusCode: 429,
  });
  finish(Response.json({}, { status: 500 }));
  expect((await first).body.state).toBe('uncertain');
  await expect(load(config).post('approve', next)).rejects.toMatchObject({
    statusCode: 429,
  });
  expect(host.post).toHaveBeenCalledOnce();
});

test('only an exact confirmed receipt can void a draft, once, at its reviewed version', async () => {
  const { post, reviewed } = load();
  const {
    body: { idempotencyKey, draftId, version },
  } = await post('approve', await reviewed());
  const target = { idempotencyKey, draftId, version };
  for (const patch of [
    { idempotencyKey: 'a'.repeat(64) },
    { draftId: 'other' },
    { version: 'v2' },
    { url: 'https://example.com' },
  ])
    await expect(post('void', { ...target, ...patch })).rejects.toThrow();
  const other = load(
    { tenantId: 'tenant-b' },
    credential.replace('tenant-a', 'tenant-b'),
  );
  await expect(other.post('void', target)).rejects.toMatchObject({
    statusCode: 409,
  });
  await expect(
    load({ writesEnabled: false }).post('void', target),
  ).rejects.toMatchObject({ statusCode: 403 });
  host.stopped = true;
  await expect(post('void', target)).rejects.toMatchObject({ statusCode: 503 });
  host.stopped = false;
  host.get.mockResolvedValueOnce(Response.json({ ...period(), frozen: true }));
  await expect(post('void', target)).rejects.toMatchObject({ statusCode: 503 });
  expect(host.post).toHaveBeenCalledOnce();
  host.post.mockResolvedValueOnce(
    Response.json({ draftId, status: 'void', version: 'v2' }),
  );
  const result = await post('void', target);
  expect(result.body).toMatchObject({
    state: 'confirmed',
    draftId,
    version: 'v2',
  });
  expect(result.body.idempotencyKey).not.toBe(idempotencyKey);
  expect(host.post).toHaveBeenLastCalledWith(
    'https://billing.example.com/v1/invoice-drafts/draft-1/void',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({
        'If-Match': '"v1"',
        'If-Period-Version': 'p1',
        'Idempotency-Key': result.body.idempotencyKey,
      }),
    }),
  );
  expect(await load().post('void', target)).toEqual(result);
  expect(host.post).toHaveBeenCalledTimes(2);
});

test('voiding spends the original gross amount and never refunds a daily claim', async () => {
  const limits = { dailyLimits: { EUR: { amountMinor: 2000, writes: 4 } } };
  const { post, reviewed } = load(limits);
  const {
    body: { idempotencyKey, draftId, version },
  } = await post('approve', await reviewed());
  const target = { idempotencyKey, draftId, version };
  const tight = load({
    dailyLimits: { EUR: { amountMinor: 1999, writes: 4 } },
  });
  await expect(tight.post('void', target)).rejects.toMatchObject({
    statusCode: 429,
  });
  host.post.mockResolvedValueOnce(
    Response.json({ draftId, status: 'void', version: 'v2' }),
  );
  expect((await post('void', target)).status).toBe(200);
  const next = await reviewed({ ...invoice, sourceDocumentId: 'order-2' });
  await expect(load(limits).post('approve', next)).rejects.toMatchObject({
    statusCode: 429,
  });
  expect(host.post).toHaveBeenCalledTimes(2);
});

test('a changed draft or ambiguous void receipt cannot confirm or trigger a retry', async () => {
  const { post, reviewed } = load();
  const {
    body: { idempotencyKey, draftId, version },
  } = await post('approve', await reviewed());
  const target = { idempotencyKey, draftId, version };
  host.post.mockResolvedValueOnce(
    Response.json({ draftId: 'other', status: 'void', version: 'v2' }),
  );
  const result = await post('void', target);
  expect(result.body.state).toBe('uncertain');
  expect(await load().post('void', target)).toEqual(result);
  expect(host.post).toHaveBeenCalledTimes(2);
});
