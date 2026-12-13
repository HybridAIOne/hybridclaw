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
  authorize: vi.fn<typeof fetchPublicHttps>(),
  post: vi.fn<typeof fetchPublicHttps>(),
}));
vi.mock('@hybridaione/hybridclaw/plugin-sdk', async () => ({
  ...(await import('../src/channels/webhook-http.js')),
  get DATA_DIR() {
    return host.dir;
  },
  fetchPublicHttps: (...args: Parameters<typeof fetchPublicHttps>) =>
    String(args[0]).endsWith('/authorize')
      ? host.authorize(...args)
      : host.post(...args),
}));

const entrypoint = '../plugins/enterprise-transactions/src/index.js';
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

beforeEach(() => {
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
  const getCredential = vi.fn(() => secret);
  plugin.register({
    pluginConfig: {
      ...destination,
      servicePrincipalId,
      humanIds: ['user_a', 'user_b'],
      writesEnabled: true,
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
    await match.entry.route.handler({
      req,
      res,
      hostedSession,
    } as unknown as Parameters<PluginAdminRouteDefinition['handler']>[0]);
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
  expect(getCredential).toHaveBeenCalledOnce();
  expect(host.authorize).toHaveBeenCalledOnce();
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
      approvalDigest: '0'.repeat(64),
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
    load({}, credential.replace('svc-a', 'other')),
    load({ humanIds: undefined }),
    load({}, credential, null),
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
  const differentTenant = load(
    { tenantId: 'tenant-b' },
    credential.replace('tenant-a', 'tenant-b'),
    { ...session, tenantId: 'tenant-b' },
  );
  expect(
    (await differentTenant.post('preview', invoice)).body.idempotencyKey,
  ).not.toBe(key);
  await expect(differentTenant.post('approve', original)).rejects.toMatchObject(
    { statusCode: 409 },
  );
  await expect(
    load(
      { origin: 'https://other.example.com' },
      credential.replace('billing', 'other'),
    ).post('approve', original),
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
  finish(draftResponse(host.post.mock.calls[0][1]));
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
    approvalDigest: body.approvalDigest,
    delegation: {
      humanId: 'user_a',
      servicePrincipalId,
      sourceVersion: 'v1',
      mode: 'draft',
      action: 'invoice.draft',
    },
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
  [200, { ...receipt, approvalDigest: 'other' }],
  [200, { ...receipt, delegation: { humanId: 'user_b' } }],
] as const)(
  'untrusted receipt %# cannot confirm or leak details',
  async (status, data) => {
    host.post.mockImplementationOnce(async (_url, options) =>
      draftResponse(options, data, status),
    );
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
  host.authorize.mockImplementationOnce(fetchPublicHttps);
  const api = load(
    { origin: 'https://127.0.0.1' },
    credential.replace('billing.example.com', '127.0.0.1'),
  );
  await expect(api.reviewed()).rejects.toMatchObject({ statusCode: 503 });
  expect(host.post).not.toHaveBeenCalled();
});

test('failed receipt persistence leaves a blocking claim after reopening', async () => {
  host.post.mockImplementationOnce(async (_url, options) => {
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
    return draftResponse(options);
  });
  const body = await load().reviewed();
  await expect(load().post('approve', body)).rejects.toMatchObject({
    statusCode: 503,
  });
  expect((await load().post('approve', body)).body.state).toBe('claimed');
  expect(host.post).toHaveBeenCalledOnce();
});

test.each([
  { subject: 'unknown' },
  { subject: 'svc-a' },
  { tenantId: 'other' },
  { mfa: false },
  { individual: false },
  { explicitAction: false },
])(
  'rejects unknown, shared or insufficient hosted identity %# before secret access',
  async (changes) => {
    const { post, getCredential } = load({}, credential, {
      ...session,
      ...changes,
    });
    await expect(post('preview', invoice)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(getCredential).not.toHaveBeenCalled();
    expect(host.authorize).not.toHaveBeenCalled();
  },
);

test('rejects forged attribution, URLs and approval flags in arguments', async () => {
  const { post, reviewed } = load();
  const body = await reviewed();
  for (const forged of [
    { humanId: 'user_b' },
    { servicePrincipalId: 'other' },
    { approved: true },
    { url: 'https://other.example.com' },
    { mode: 'draft' },
  ]) {
    await expect(
      post('preview', { ...invoice, ...forged }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(post('approve', { ...body, ...forged })).rejects.toMatchObject(
      { statusCode: 409 },
    );
  }
  expect(host.post).not.toHaveBeenCalled();
});

test.each([
  { allowed: false },
  { allowed: 'true' },
  { tenantId: 'other' },
  { servicePrincipalId: 'other' },
  { principalType: 'human' },
  { serviceRole: 'admin' },
  { humanRole: 'auditor' },
  { humanId: 'user_b' },
  { customerId: 'other' },
  { sourceDocumentId: 'other' },
  { action: 'invoice.issue' },
  { changeDigest: 'other' },
  { sourceVersion: '' },
  { mode: 'unknown' },
])('refuses a mismatched or denied downstream grant %#', async (changes) => {
  host.authorize.mockImplementationOnce(grant(changes));
  await expect(load().reviewed()).rejects.toMatchObject({ statusCode: 403 });
  expect(host.post).not.toHaveBeenCalled();
});

test('fails closed without disclosing unavailable authorization responses', async () => {
  for (const fail of [
    async () => {
      throw new Error('private upstream details');
    },
    async () => new Response('private upstream details', { status: 200 }),
    async () => new Response('private upstream details', { status: 503 }),
  ]) {
    host.authorize.mockImplementationOnce(fail);
    await expect(load().reviewed()).rejects.toMatchObject({
      statusCode: 503,
      message: expect.not.stringContaining('private'),
    });
  }
  expect(host.post).not.toHaveBeenCalled();
});

test('rechecks access before dispatch and before disclosing a stored receipt', async () => {
  const { post, reviewed } = load();
  const body = await reviewed();
  const other = load({}, credential, { ...session, subject: 'user_b' });
  await expect(other.post('approve', body)).rejects.toMatchObject({
    statusCode: 409,
  });
  host.authorize.mockImplementationOnce(grant({ sourceVersion: 'v2' }));
  await expect(post('approve', body)).rejects.toMatchObject({
    statusCode: 409,
  });
  host.authorize.mockImplementationOnce(grant({ allowed: false }));
  await expect(post('approve', body)).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(host.post).not.toHaveBeenCalled();
  expect((await post('approve', body)).body.state).toBe('confirmed');
  host.authorize.mockImplementationOnce(grant({ allowed: false }));
  await expect(post('approve', body)).rejects.toMatchObject({
    statusCode: 403,
  });
  await expect(
    other.post('approve', await other.reviewed()),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect(host.post).toHaveBeenCalledOnce();
});

function protectedReview() {
  host.authorize.mockImplementation(grant({ mode: 'human-only' }));
  host.post.mockImplementation(async (url, options) => {
    const { tenantId, delegation, approvalDigest } = JSON.parse(
      String(options?.body),
    );
    const common = {
      tenantId,
      delegation,
      approvalDigest,
      handoffId: 'review-1',
      ignored: 'private detail',
    };
    if (String(url).endsWith('/handoffs'))
      return Response.json({
        ...common,
        status: 'pending',
        url: 'https://other.example.com',
      });
    if (String(url).endsWith('/handoffs/status'))
      return Response.json({
        ...common,
        actorType: 'human',
        completedBy: session.subject,
        status: 'completed',
        receiptId: 'receipt-1',
        sourceDocumentId: invoice.sourceDocumentId,
        customerId: invoice.customerId,
      });
    throw new Error('Unexpected request');
  });
  return load();
}

function readDelegation() {
  const db = new DatabaseSync(
    path.join(host.dir, 'enterprise-transactions.sqlite'),
    { readOnly: true },
  );
  try {
    return db.prepare('SELECT * FROM invoice_delegations').get();
  } finally {
    db.close();
  }
}

test('hands off at the fixed origin and verifies the exact human completion without dispatch', async () => {
  const { post, reviewed } = protectedReview();
  const body = await reviewed();
  await expect(post('approve', body)).rejects.toMatchObject({
    statusCode: 403,
  });
  await expect(post('verify', body)).rejects.toMatchObject({ statusCode: 409 });
  expect(host.post).not.toHaveBeenCalled();
  const link = await post('handoff', body);
  expect(link.body).toEqual({
    status: 'pending',
    url: 'https://billing.example.com/invoice-reviews/review-1',
    approvalDigest: body.approvalDigest,
  });
  expect(readDelegation()?.receipt_hash).toBeNull();
  host.authorize.mockImplementationOnce(grant({ allowed: false }));
  await expect(post('verify', body)).rejects.toMatchObject({ statusCode: 403 });
  const other = load({}, credential, { ...session, subject: 'user_b' });
  await expect(other.post('verify', body)).rejects.toMatchObject({
    statusCode: 409,
  });
  const result = await load().post('verify', body);
  expect(result.body).toEqual({
    status: 'completed',
    approvalDigest: body.approvalDigest,
    receiptHash: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  const stored = readDelegation();
  expect(stored).toMatchObject({
    approval_digest: body.approvalDigest,
    receipt_hash: result.body.receiptHash,
    verified_at: expect.any(Number),
  });
  expect(JSON.stringify(stored)).not.toMatch(
    /user_a|svc-a|test-key|receipt-1|private detail|customer-1|order-1/,
  );
  expect(await post('verify', body)).toEqual(result);
  expect(readDelegation()).toEqual(stored);
  expect(host.post.mock.calls.map(([url]) => url)).toEqual(
    ['handoffs', 'handoffs/status', 'handoffs/status'].map(
      (suffix) => destination.origin + '/v1/invoice-drafts/' + suffix,
    ),
  );
  host.authorize.mockImplementation(grant({}));
  await expect(post('approve', await reviewed())).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(host.post).toHaveBeenCalledTimes(3);
});

test.each([
  { completedBy: 'user_b' },
  { actorType: 'service' },
  { handoffId: 'other' },
  { status: 'pending' },
  { sourceDocumentId: 'other' },
  { customerId: 'other' },
  { receiptId: 'test-key' },
  { tenantId: 'other' },
  { approvalDigest: 'other' },
  { delegation: { sourceVersion: 'v2' } },
])(
  'does not certify a mismatched downstream completion %#',
  async (changes) => {
    const { post, reviewed } = protectedReview();
    const body = await reviewed();
    await post('handoff', body);
    const adapter = host.post.getMockImplementation();
    if (!adapter) throw new Error('Missing adapter');
    host.post.mockImplementationOnce(async (...args) => {
      const result = await (await adapter(...args)).json();
      return Response.json({
        ...result,
        ...changes,
        delegation: { ...result.delegation, ...changes.delegation },
      });
    });
    await expect(post('verify', body)).rejects.toMatchObject({
      statusCode: expect.toBeOneOf([403, 409]),
    });
    expect(readDelegation()?.receipt_hash).toBeNull();
  },
);

test('declines staging while disabled and rejects unsafe handoff identifiers', async () => {
  const { post, reviewed } = protectedReview();
  const body = await reviewed();
  await expect(
    load({ writesEnabled: false }).post('handoff', body),
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(host.post).not.toHaveBeenCalled();
  const adapter = host.post.getMockImplementation();
  if (!adapter) throw new Error('Missing adapter');
  for (const handoffId of ['../other', 'test-key', '//other.example.com']) {
    host.post.mockImplementationOnce(async (...args) => {
      const result = await (await adapter(...args)).json();
      return Response.json({ ...result, handoffId });
    });
    await expect(post('handoff', body)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(readDelegation()?.handoff_id).toBeNull();
  }
});

test('never reports completion when the receipt cannot be persisted', async () => {
  const { post, reviewed } = protectedReview();
  const body = await reviewed();
  await post('handoff', body);
  const db = new DatabaseSync(
    path.join(host.dir, 'enterprise-transactions.sqlite'),
  );
  try {
    db.exec(
      "CREATE TRIGGER fail BEFORE UPDATE ON invoice_delegations BEGIN SELECT RAISE(FAIL,'disk failure'); END",
    );
  } finally {
    db.close();
  }
  await expect(post('verify', body)).rejects.toMatchObject({ statusCode: 503 });
  expect(readDelegation()?.receipt_hash).toBeNull();
});
