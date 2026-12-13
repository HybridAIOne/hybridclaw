import { hash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
import { stableStringify } from '../src/utils/stable-json.js';
import {
  actorSha256,
  credentialFor,
  evidencePolicy,
} from './helpers/enterprise-evidence.js';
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

const owner = 'reviewer-a';
function installTable(tenantId: string, revision = 'v1') {
  const table = {
    schemaVersion: 1,
    revision,
    tenantId,
    rows: [{ currency: 'EUR', maxTotalMinor: 1000, maxTermDays: 30 }],
  };
  const raw = JSON.stringify(table, null, 2) + '\n';
  writeFileSync(path.join(host.dir, 'enterprise-invoice-rules.json'), raw);
  return hash('sha256', raw);
}

beforeEach(() => {
  host.dir = temp();
  host.post
    .mockReset()
    .mockImplementation(async () => Response.json(receipt, { status: 201 }));
});

function load(config: Record<string, unknown> = {}, secret = credential) {
  const routes = new PluginAdminRouteRegistry();
  const tools: PluginToolDefinition[] = [];
  const getCredential = vi.fn((key: string) => credentialFor(key, secret));
  plugin.register({
    registerService: vi.fn(),
    registerCliCommand: vi.fn(),
    pluginConfig: {
      ...evidencePolicy,
      ...destination,
      writesEnabled: true,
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
      actorSha256,
      params: match.params,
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

test('only an admin approval route may submit a write', async () => {
  const { tools, routes, post, getCredential } = load();
  expect(tools.map((tool) => tool.name)).toEqual([
    'enterprise_invoice_preview',
  ]);
  const preview = tools[0].handler(
    {
      lines: [{ quantity: line.quantity, unitPriceMinor: line.unitPriceMinor }],
      totalMinor: invoice.totalMinor,
    },
    {} as never,
  );
  expect(() => tools[0].handler(invoice, {} as never)).toThrow();
  expect(getCredential).not.toHaveBeenCalled();
  expect(preview).toMatchObject({ lines: [{ lineTotalMinor: 1000 }] });
  expect(() =>
    tools[0].handler({ ...invoice, approve: true }, {} as never),
  ).toThrow();
  for (const { route } of routes.snapshot()) {
    const review = route.path.includes('/exceptions');
    expect(route.rbacAction).toBe(
      review
        ? 'admin.enterprise-transactions.review'
        : 'admin.enterprise-transactions.approve',
    );
    const other = review
      ? 'admin.enterprise-transactions.approve'
      : 'admin.enterprise-transactions.review';
    expect(isAdminActionAllowed({ actions: [other] }, route.rbacAction)).toBe(
      false,
    );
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
  expect(getCredential).not.toHaveBeenCalledWith(
    'TOOL_ONLY__ENTERPRISE_TRANSACTIONS__SERVICE',
  );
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
  expect(await load().cases()).toMatchObject([{ code: 'write_unconfirmed' }]);
  finish(Response.json(receipt));
  const result = await first;
  expect(await load().cases()).toEqual([]);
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
  expect(await load().cases()).toMatchObject([{ code: 'write_unconfirmed' }]);
  expect(host.post).toHaveBeenCalledOnce();
});

test('invalid invoices share one protected case across preview, approval and reopen', async () => {
  const api = load();
  const raw = { ...invoice, totalMinor: 999, privateNote: 'sensitive detail' };
  expect(() => api.tools[0].handler(raw, {} as never)).toThrow();
  await Promise.all([
    expect(api.post('preview', raw)).rejects.toMatchObject({ statusCode: 400 }),
    expect(api.post('approve', { invoice: raw })).rejects.toMatchObject({
      statusCode: 400,
    }),
  ]);
  const cases = await load().cases();
  expect(cases).toHaveLength(1);
  expect(cases[0]).toMatchObject({
    owner,
    code: 'invalid_invoice',
    state: 'open',
    before: { currency: 'EUR', totalMinor: 999 },
    idempotency_key: (await api.post('preview', invoice)).body.idempotencyKey,
  });
  const persisted = readFileSync(
    path.join(host.dir, 'enterprise-transactions.sqlite'),
  );
  for (const field of [
    invoice.sourceDocumentId,
    invoice.customerId,
    raw.privateNote,
    line.description,
    'test-key',
  ]) {
    expect(persisted.includes(Buffer.from(field))).toBe(false);
  }
  expect(await load({ tenantId: 'tenant-b' }).cases()).toEqual([]);
  expect(host.post).not.toHaveBeenCalled();
});

test('bad envelopes and missing review configuration fail before dispatch', async () => {
  const api = load();
  await expect(api.post('approve', [])).rejects.toMatchObject({
    statusCode: 400,
  });
  expect(await api.cases()).toMatchObject([{ code: 'invalid_request' }]);
  await expect(load({ reviewOwner: '' }).reviewed()).rejects.toMatchObject({
    statusCode: 400,
  });
  expect(host.post).not.toHaveBeenCalled();
});

test('rule violations stop proposals and approvals, and a new table invalidates prior review', async () => {
  const api = load();
  const original = await api.reviewed();
  const raw = { ...invoice, dueDate: '2027-01-01' };
  expect(() => api.tools[0].handler(raw, {} as never)).toThrow();
  await expect(
    api.post('approve', { ...original, invoice: raw }),
  ).rejects.toMatchObject({ statusCode: 400 });
  const { rules } = (await api.post('preview', invoice)).body;
  expect(await api.cases()).toMatchObject([
    {
      code: 'term_limit',
      rule_revision: rules.revision,
      rule_sha256: rules.sha256,
    },
  ]);
  const rotated = load({
    rulesSha256: installTable(destination.tenantId, 'v2'),
  });
  await expect(api.post('approve', original)).rejects.toMatchObject({
    statusCode: 400,
  });
  await expect(rotated.post('approve', original)).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(
    (await rotated.cases()).map(({ code }: { code: string }) => code).sort(),
  ).toEqual(['approval_mismatch', 'rules_unavailable', 'term_limit']);
  expect(host.post).not.toHaveBeenCalled();
});

test('one owner review wins across handles and exports only sanitized regression facts', async () => {
  const api = load();
  await expect(
    api.post('preview', { ...invoice, totalMinor: 999 }),
  ).rejects.toMatchObject({ statusCode: 400 });
  const [{ case_id: id }] = await api.cases();
  const review = 'exceptions/' + id + '/review';
  const exportPath = 'exceptions/' + id + '/regression';
  const body = { reviewer: owner, action: 'override', invoice };
  await expect(api.get(exportPath)).rejects.toMatchObject({ statusCode: 409 });
  await expect(
    load({ tenantId: 'tenant-b' }).post(review, body),
  ).rejects.toMatchObject({ statusCode: 404 });
  for (const bad of [
    { reviewer: 'other' },
    { reason: 'sensitive detail' },
    { invoice: { ...invoice, sourceDocumentId: 'another' } },
    { invoice: { ...invoice, totalMinor: 998 } },
    { action: 'retry' },
  ]) {
    await expect(api.post(review, { ...body, ...bad })).rejects.toMatchObject({
      statusCode: 400,
    });
  }
  const results = await Promise.allSettled([
    api.post(review, body),
    load().post(review, body),
  ]);
  expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  expect(results).toContainEqual(
    expect.objectContaining({
      status: 'rejected',
      reason: expect.objectContaining({ statusCode: 409 }),
    }),
  );
  expect(await load().cases()).toEqual([]);
  const [closed] = await load().cases('?state=overridden');
  expect(closed).toMatchObject({
    reviewer: owner,
    before: { totalMinor: 999 },
    after: { totalMinor: 1000 },
  });
  const { body: exported } = await load().get(exportPath);
  const [{ caseId, input }] = exported.inputs;
  expect(JSON.parse(input).before).toEqual(closed.before);
  expect(exported.outcome).toEqual({
    caseId,
    inputSha256: hash('sha256', input),
    action: 'invoice.draft',
    currency: 'EUR',
    amountMinor: 999,
    origin: 'synthetic',
    severity: 'edge',
    human: {
      caseId,
      eventSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      verdict: {
        decision: 'propose',
        payloadSha256: hash('sha256', stableStringify(closed.after)),
      },
    },
  });
  for (const field of [
    owner,
    id,
    closed.idempotency_key,
    invoice.sourceDocumentId,
    invoice.customerId,
    line.description,
  ]) {
    expect(JSON.stringify(exported)).not.toContain(field);
  }
  expect(host.post).not.toHaveBeenCalled();
});

test('uncertain writes require reconciliation and remain non-retryable after closure', async () => {
  host.post.mockRejectedValueOnce(new Error('sensitive detail'));
  const api = load();
  const body = await api.reviewed();
  await api.post('approve', body);
  await load().post('approve', body);
  const rows = await api.cases();
  expect(rows).toMatchObject([{ code: 'write_unconfirmed', state: 'open' }]);
  const review = 'exceptions/' + rows[0].case_id + '/review';
  await expect(
    api.post(review, { reviewer: owner, action: 'dismiss' }),
  ).rejects.toMatchObject({ statusCode: 400 });
  await api.post(review, { reviewer: owner, action: 'reconciled' });
  expect((await load().post('approve', body)).body.state).toBe('uncertain');
  expect(await api.cases()).toEqual([]);
  expect(host.post).toHaveBeenCalledOnce();
});

test('a failed case insert rolls back the claim before any adapter call', async () => {
  const api = load();
  await api.cases();
  const db = new DatabaseSync(
    path.join(host.dir, 'enterprise-transactions.sqlite'),
  );
  try {
    db.exec(
      "CREATE TRIGGER fail BEFORE INSERT ON invoice_reviews BEGIN SELECT RAISE(FAIL,'disk failure'); END",
    );
    await expect(
      api.post('approve', await api.reviewed()),
    ).rejects.toMatchObject({ statusCode: 503 });
    expect(host.post).not.toHaveBeenCalled();
    await expect(api.post('preview', {})).rejects.toMatchObject({
      statusCode: 503,
    });
    db.exec('DROP TRIGGER fail');
    expect((await api.post('approve', await api.reviewed())).body.state).toBe(
      'confirmed',
    );
    expect(await api.cases()).toEqual([]);
    expect(
      db.prepare('SELECT rule_revision,rule_sha256 FROM invoice_reviews').get(),
    ).toEqual({
      rule_revision: 'v1',
      rule_sha256: hash(
        'sha256',
        readFileSync(path.join(host.dir, 'enterprise-invoice-rules.json')),
      ),
    });
  } finally {
    db.close();
  }
});

test('dismissals are terminal, scoped and excluded from regression export', async () => {
  const api = load();
  const raw = { ...invoice, currency: 'GBP' };
  await expect(api.post('preview', raw)).rejects.toMatchObject({
    statusCode: 400,
  });
  const [{ case_id: id }] = await api.cases();
  await api.post(`exceptions/${id}/review`, {
    action: 'dismiss',
    reviewer: owner,
  });
  await expect(api.post('preview', raw)).rejects.toMatchObject({
    statusCode: 400,
  });
  expect(await load().cases()).toEqual([]);
  expect(await api.cases('?state=dismissed')).toMatchObject([{ case_id: id }]);
  expect(await api.cases(`?state=dismissed&after=${id}`)).toEqual([]);
  await expect(api.cases('?state=confirmed')).rejects.toMatchObject({
    statusCode: 400,
  });
  await expect(api.get(`exceptions/${id}/regression`)).rejects.toMatchObject({
    statusCode: 409,
  });
});
