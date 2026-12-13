import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { expect, test } from 'vitest';
import { stableStringify } from '../src/utils/stable-json.js';
import {
  host,
  invoice,
  load,
  credential,
  owner,
  installTable,
  line,
  destination,
  session,
} from './helpers/enterprise-transactions.js';

test('invalid invoices share one protected case across tool, preview, approval and reopen', async () => {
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
    expect(() => api.tools[0].handler({}, {} as never)).toThrow(
      expect.objectContaining({ statusCode: 503 }),
    );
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

test('only the authenticated review owner can see and close a queued exception', async () => {
  const api = load();
  await expect(api.post('preview', {})).rejects.toMatchObject({
    statusCode: 400,
  });
  const [row] = await api.cases();
  const path = 'exceptions/' + row.case_id + '/review';
  const review = { reviewer: owner, action: 'dismiss' };
  for (const who of [
    null,
    { ...session },
    { ...session, subject: owner, mfa: false },
    { ...session, subject: owner, tenantId: 'tenant-b' },
  ]) {
    const other = load({}, credential, who);
    await expect(other.cases()).rejects.toMatchObject({ statusCode: 403 });
    await expect(other.post(path, review)).rejects.toMatchObject({
      statusCode: 403,
    });
  }
  expect(await api.cases()).toHaveLength(1);
  await api.post(path, review);
  expect(await api.cases()).toEqual([]);
});
