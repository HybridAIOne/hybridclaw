import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { Readable } from 'node:stream';
import { beforeEach, expect, test, vi } from 'vitest';
import { PluginAdminRouteRegistry } from '../src/plugins/plugin-admin-routes.js';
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
  post: vi.fn<typeof fetchPublicHttps>(),
}));
vi.mock('@hybridaione/hybridclaw/plugin-sdk', async () => ({
  ...(await import('../src/channels/webhook-http.js')),
  get DATA_DIR() {
    return host.dir;
  },
  fetchPublicHttps: host.post,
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
  ignored: 'sensitive detail',
};

beforeEach(() => {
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
    pluginConfig: { ...destination, writesEnabled: true, ...config },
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
    body: { state: 'confirmed', idempotencyKey, draftId: 'draft-1' },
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
  host.post.mockImplementationOnce(fetchPublicHttps);
  const api = load(
    { origin: 'https://127.0.0.1' },
    credential.replace('billing.example.com', '127.0.0.1'),
  );
  expect((await api.post('approve', await api.reviewed())).body.state).toBe(
    'uncertain',
  );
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
