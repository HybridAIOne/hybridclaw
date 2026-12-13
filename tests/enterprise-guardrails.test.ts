import fs from 'node:fs';
import { expect, onTestFinished, test, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { validatePluginConfig } from '../src/plugins/plugin-config-validation.js';
import {
  host,
  period,
  load,
  credential,
  session,
  invoice,
  grant,
  draftResponse,
} from './helpers/enterprise-transactions.js';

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
      { ...session, tenantId: 'tenant-b' },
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
  onTestFinished(() => {
    vi.useRealTimers();
  });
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
    { ...session, tenantId: 'tenant-b' },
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
  host.post.mockImplementationOnce(async (_url, options) =>
    draftResponse(options, { draftId, status: 'void', version: 'v2' }),
  );
  const result = await post('void', target);
  expect(
    JSON.parse(String(host.authorize.mock.calls.at(-1)?.[1]?.body)),
  ).toMatchObject({
    action: 'invoice.void',
    originalKey: idempotencyKey,
    draftId,
    draftVersion: version,
    humanId: session.subject,
  });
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
  host.post.mockImplementationOnce(async (_url, options) =>
    draftResponse(options, { draftId, status: 'void', version: 'v2' }),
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

test('requires a separate current human grant for the exact reversal before returning a stored receipt', async () => {
  const { post, reviewed } = load();
  const {
    body: { idempotencyKey, draftId, version },
  } = await post('approve', await reviewed());
  const target = { idempotencyKey, draftId, version };
  await expect(
    load({}, credential, null).post('void', target),
  ).rejects.toMatchObject({ statusCode: 403 });
  for (const denial of [
    { mode: 'human-only' },
    { allowed: false },
    { draftId: 'other' },
    { action: 'invoice.draft' },
    { sourceVersion: 'v2' },
  ]) {
    host.authorize.mockImplementationOnce(grant(denial));
    await expect(post('void', target)).rejects.toMatchObject({
      statusCode: 403,
    });
  }
  expect(host.post).toHaveBeenCalledOnce();
  host.post.mockImplementationOnce(async (_url, options) =>
    draftResponse(options, { draftId, status: 'void', version: 'v2' }),
  );
  expect((await post('void', target)).body.state).toBe('confirmed');
  host.authorize.mockImplementationOnce(grant({ allowed: false }));
  await expect(post('void', target)).rejects.toMatchObject({ statusCode: 403 });
  expect(host.post).toHaveBeenCalledTimes(2);
});
