import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PluginAdminRouteRegistry } from '../src/plugins/plugin-admin-routes.js';
import type {
  HybridClawPluginDefinition,
  PluginAdminRouteDefinition,
  PluginCliCommandDefinition,
  PluginService,
} from '../src/plugins/plugin-types.js';
import {
  actor,
  actorSha256,
  decision as artifact,
  credentialFor,
  evidencePolicy,
  sha,
} from './helpers/enterprise-evidence.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const temp = useTempDir();
useCleanMocks({ restoreAllMocks: true });
const host = vi.hoisted(() => ({ dir: '', post: vi.fn() }));
vi.mock('@hybridaione/hybridclaw/plugin-sdk', async () => ({
  ...(await import('../src/channels/webhook-http.js')),
  get DATA_DIR() {
    return host.dir;
  },
  isGatewayReadOnly: () => false,
  fetchPublicHttps: async (
    url: string,
    options: { method: string; body: string },
  ) => {
    if (options.method === 'GET') {
      const params = new URL(url).searchParams;
      return Response.json({
        tenantId: params.get('tenantId'),
        issueDate: params.get('issueDate'),
        open: true,
        frozen: false,
        version: 'p1',
        checkedAt: Date.now(),
      });
    }
    const body = JSON.parse(options.body);
    if (url.endsWith('/authorize'))
      return Response.json({
        ...body,
        allowed: true,
        mode: 'draft',
        principalType: 'service',
        servicePrincipalId: 'svc-a',
        serviceRole: 'invoice-drafter',
        humanRole: 'invoice-operator',
        sourceVersion: 'v1',
      });
    const response = await host.post(url, options);
    if (!response.ok) return response;
    const { tenantId, delegation, approvalDigest } = body;
    return Response.json({
      tenantId,
      delegation,
      approvalDigest,
      version: 'v1',
      ...(await response.json()),
    });
  },
}));
const entrypoint = '../plugins/enterprise-transactions/src/index.js';
const plugin: HybridClawPluginDefinition = (await import(entrypoint)).default;
const rules = readFileSync(
  'plugins/enterprise-transactions/enterprise-invoice-rules.example.json',
  'utf8',
);
const destination = {
  tenantId: JSON.parse(rules).tenantId,
  origin: 'https://billing.example.com',
};
const invoice = {
  sourceDocumentId: 'order-a',
  customerId: 'customer-a',
  currency: 'EUR',
  issueDate: '2026-01-01',
  dueDate: '2026-01-02',
  lines: [
    { quantity: 1, unitPriceMinor: 500, description: 'private-description' },
  ],
  totalMinor: 500,
};
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const decision = JSON.stringify(artifact) + '\n';
let dbPath: string;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  host.dir = temp();
  dbPath = path.join(host.dir, 'enterprise-transactions.sqlite');
  writeFileSync(path.join(host.dir, 'enterprise-invoice-rules.json'), rules);
  writeFileSync(
    path.join(host.dir, 'enterprise-shadow-decision.json'),
    decision,
  );
  host.post.mockReset().mockImplementation(async () =>
    Response.json({
      status: 'draft',
      draftId: 'draft-a',
      ignored: 'private-response',
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
});

function load(
  options: Record<string, unknown> = {},
  credentials = credentialFor,
) {
  const routes = new PluginAdminRouteRegistry();
  const error = vi.fn();
  let command: PluginCliCommandDefinition;
  let service: PluginService;
  plugin.register({
    pluginConfig: {
      ...evidencePolicy,
      ...destination,
      writesEnabled: true,
      servicePrincipalId: 'svc-a',
      humanIds: ['operator-a'],
      dailyLimits: { EUR: { amountMinor: 10000, writes: 10 } },
      maxConcurrent: 2,
      writesPerMinute: 4,
      rulesSha256: sha(rules),
      reviewOwner: 'reviewer-a',
      submissionMode: 'autonomous',
      release: {
        decisionSha256: sha(decision),
        profileSha256: sha('profile'),
        maxAgeMs: 30000,
        expiresAt: Date.now() + 60000,
        runnerPublicKey: publicKey
          .export({ format: 'der', type: 'spki' })
          .toString('base64'),
      },
      ...options,
    },
    logger: { error },
    getCredential: (key: string) =>
      credentials(
        key,
        JSON.stringify({
          ...destination,
          servicePrincipalId: 'svc-a',
          token: 'test-key',
        }),
      ),
    registerTool: vi.fn(),
    registerAdminRoute: (route: PluginAdminRouteDefinition) =>
      routes.register(plugin.id, route),
    registerCliCommand: (cli: PluginCliCommandDefinition) => {
      command = cli;
    },
    registerService: (svc: PluginService) => {
      service = svc;
    },
  } as unknown as Parameters<HybridClawPluginDefinition['register']>[0]);

  async function post(
    action: string,
    data: unknown,
    actor: string | null = actorSha256,
  ) {
    const match = routes.match(
      'POST',
      '/api/admin/enterprise-transactions/' + action,
    );
    if (match?.kind !== 'route') throw new Error('Missing route');
    const { handler } = match.entry.route;
    const req = Object.assign(
      Readable.from([Buffer.from(JSON.stringify(data))]),
      { headers: { 'content-type': 'application/json' } },
    );
    const res = { setHeader: vi.fn(), end: vi.fn() };
    await handler({
      req,
      res,
      params: match.params,
      actorSha256: actor,
      hostedSession: {
        subject: action.startsWith('exceptions') ? 'reviewer-a' : 'operator-a',
        tenantId: destination.tenantId,
        individual: true,
        mfa: true,
        explicitAction: true,
      },
    } as unknown as Parameters<typeof handler>[0]);
    return JSON.parse(res.end.mock.calls[0][0]);
  }
  async function approve(costMicrosUsd: number | null = 150) {
    const { approvalDigest } = await post('preview', invoice);
    const input = { refSha256: sha('ref'), sha256: sha('input') };
    const payload = {
      ...actor,
      input,
      retrieved: [{ refSha256: sha('source'), sha256: sha('document') }],
      issuedAt: Date.now(),
      approvalDigest,
      decisionSha256: sha(decision),
      costMicrosUsd,
    };
    const signature = sign(
      null,
      Buffer.from(JSON.stringify(payload)),
      privateKey,
    ).toString('hex');
    return { invoice, approvalDigest, run: { ...payload, signature } };
  }
  async function cli(...args: string[]) {
    const print = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await command.run(args);
      return JSON.parse(print.mock.calls[0][0]);
    } finally {
      print.mockRestore();
    }
  }
  async function sample() {
    try {
      await service.start?.();
    } finally {
      await service.stop?.();
    }
  }
  return { post, approve, cli, sample, error };
}

test('replays a signed receipt offline without changing the ledger, revealing customer data or repeating a write', async () => {
  const { post, approve, cli } = load();
  const body = await approve();
  const receipt = await post('approve', body);
  await post('approve', body);
  const bytes = readFileSync(dbPath);
  const trace = await cli('replay', receipt.idempotencyKey);
  expect(trace).toMatchObject({
    mode: 'autonomous',
    actorSha256,
    run: { ...actor, input: body.run.input, retrieved: body.run.retrieved },
    approvalDigest: body.approvalDigest,
    outcome: 'confirmed',
    receiptSha256: sha('draft-a'),
    call: 'POST /v1/invoice-drafts',
    periodVersionSha256: sha('p1'),
    receiptVersionSha256: sha('v1'),
    createdAt: Date.now(),
    completedAt: Date.now(),
  });
  expect(await cli('metrics')).toMatchObject({
    total: 1,
    autonomous: 1,
    autonomousSuccessRate: 1,
    exceptionRate: 0,
    costMicrosUsd: 150,
  });
  expect(readFileSync(dbPath).equals(bytes)).toBe(true);
  for (const secret of [
    'test-key',
    'private-description',
    'private-response',
    'customer-a',
    'order-a',
  ]) {
    expect(bytes.includes(secret)).toBe(false);
    expect(JSON.stringify(trace)).not.toContain(secret);
  }
  expect(host.post).toHaveBeenCalledOnce();
});

test('rejects actorless approval, missing attestation and tampered decision before dispatch', async () => {
  const { post, approve } = load();
  const body = await approve();
  await expect(post('approve', body, null)).rejects.toMatchObject({
    statusCode: 403,
  });
  await expect(
    post('approve', { invoice, approvalDigest: body.approvalDigest }),
  ).rejects.toMatchObject({ statusCode: 403 });
  writeFileSync(
    path.join(host.dir, 'enterprise-shadow-decision.json'),
    decision + ' ',
  );
  await expect(post('approve', body)).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(host.post).not.toHaveBeenCalled();
});

test('retention removes traces before metrics and preserves duplicate protection', async () => {
  const { post, approve, cli, sample } = load();
  const { idempotencyKey } = await post('approve', await approve(null));
  vi.setSystemTime(Date.now() + 86400000);
  await expect(cli('replay', idempotencyKey)).rejects.toThrow();
  await sample();
  expect(await cli('metrics')).toMatchObject({
    total: 1,
    costMicrosUsd: null,
    missingCost: 1,
  });
  expect(readFileSync(dbPath).includes(sha('document'))).toBe(false);
  vi.setSystemTime(Date.now() + 2 * 86400000);
  await sample();
  expect(await cli('metrics')).toMatchObject({
    total: 0,
    exceptionRate: null,
    overrideRate: null,
    autonomousSuccessRate: null,
    costMicrosUsd: null,
  });
  const next = load();
  expect(await next.post('approve', await next.approve())).toMatchObject({
    state: 'confirmed',
  });
  expect(host.post).toHaveBeenCalledOnce();
});

test('detects changed traces during replay and monitoring without logging the altered content', async () => {
  const { post, approve, cli, sample, error } = load();
  const { idempotencyKey } = await post('approve', await approve());
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("UPDATE invoice_evidence SET trace='private-value'");
  } finally {
    db.close();
  }
  await expect(cli('replay', idempotencyKey)).rejects.toThrow();
  await expect(cli('metrics')).rejects.toThrow();
  await sample();
  expect(error).toHaveBeenCalledOnce();
  expect(JSON.stringify(error.mock.calls)).not.toContain('private-value');
});

test('alerts persist across restarts and rearm after recovery', async () => {
  const first = load();
  await first.post('approve', await first.approve());
  await first.sample();
  expect(first.error).toHaveBeenCalledWith(
    { responder: 'oncall-a', crossed: ['costMicrosUsd'] },
    expect.any(String),
  );
  const next = load();
  await next.sample();
  expect(next.error).not.toHaveBeenCalled();
  await load({
    thresholds: { ...evidencePolicy.thresholds, costMicrosUsd: 150 },
  }).sample();
  await next.sample();
  expect(next.error).toHaveBeenCalledOnce();
});

test('a different ledger receipt invalidates replay', async () => {
  const { post, approve, cli } = load();
  const { idempotencyKey } = await post('approve', await approve());
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("UPDATE invoice_writes SET draft_id='other-draft'");
  } finally {
    db.close();
  }
  await expect(cli('replay', idempotencyKey)).rejects.toThrow();
});

test('missing keys and unsafe retention policies fail closed before writes', async () => {
  for (const options of [
    { metricDays: 0 },
    { traceDays: 4 },
    { thresholds: {} },
    { responder: 'unsafe\nvalue' },
  ]) {
    const { post } = load(options);
    await expect(post('approve', { invoice })).rejects.toMatchObject({
      statusCode: 503,
    });
  }
  await expect(
    load({}, () => undefined).post('approve', { invoice }),
  ).rejects.toMatchObject({ statusCode: 503 });
  expect(host.post).not.toHaveBeenCalled();
});

test('lost receipts count as exceptions with missing costs and trigger threshold alerts', async () => {
  const { post, approve, cli, sample, error } = load();
  host.post.mockRejectedValueOnce(new Error('private-error'));
  const { idempotencyKey } = await post('approve', await approve(null));
  const trace = await cli('replay', idempotencyKey);
  expect(trace).toMatchObject({ outcome: 'uncertain', receiptSha256: null });
  const metrics = await cli('metrics');
  expect(metrics).toMatchObject({
    total: 1,
    exceptions: 1,
    exceptionRate: 1,
    autonomousSuccessRate: 0,
    missingCost: 1,
    costMicrosUsd: null,
  });
  await sample();
  expect(error).toHaveBeenCalledWith(
    {
      responder: 'oncall-a',
      crossed: [
        'exceptionRate',
        'autonomousSuccessRate',
        'missingAutonomousCost',
      ],
    },
    expect.any(String),
  );
  expect(JSON.stringify([metrics, trace, error.mock.calls])).not.toContain(
    'private-error',
  );
});

test('evidence failure rolls back the claim before adapter dispatch', async () => {
  const { post, approve, cli, sample } = load();
  await sample();
  const body = await approve();
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(
      "CREATE TRIGGER blocked BEFORE INSERT ON invoice_evidence BEGIN SELECT RAISE(FAIL,'private-failure'); END",
    );
    await expect(post('approve', body)).rejects.toMatchObject({
      statusCode: 503,
    });
    expect(host.post).not.toHaveBeenCalled();
    expect(await cli('metrics')).toMatchObject({ total: 0, pending: 0 });
    db.exec('DROP TRIGGER blocked');
    expect(await post('approve', body)).toMatchObject({ state: 'confirmed' });
  } finally {
    db.close();
  }
});

test('an unfinished dispatch remains pending and is excluded from success rates', async () => {
  const { post, approve, cli } = load();
  let start!: () => void;
  let finish!: (response: Response) => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const done = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  host.post.mockImplementationOnce(() => {
    start();
    return done;
  });
  const result = post('approve', await approve());
  await started;
  try {
    expect(await cli('metrics')).toMatchObject({
      total: 0,
      pending: 1,
      autonomousSuccessRate: null,
      active: ['unconfirmedDispatch'],
    });
  } finally {
    finish(Response.json({ draftId: 'draft-a', status: 'draft' }));
    await result;
  }
});

test('a reviewed correction counts once and records both operator digests', async () => {
  const { post, cli } = load();
  const raw = { ...invoice, totalMinor: 999 };
  for (let i = 0; i < 2; i++)
    await expect(post('preview', raw)).rejects.toMatchObject({
      statusCode: 400,
    });
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let id: string;
  try {
    id = String(
      db.prepare('SELECT case_id FROM invoice_reviews').get()?.case_id,
    );
  } finally {
    db.close();
  }
  const reviewer = sha('operator-b');
  await post(
    'exceptions/' + id + '/review',
    { action: 'override', invoice, reviewer: 'reviewer-a' },
    reviewer,
  );
  expect(await cli('metrics')).toMatchObject({
    total: 1,
    exceptionRate: 1,
    overrideRate: 1,
  });
  expect(await cli('replay', id)).toMatchObject({
    actorSha256,
    reviewerSha256: reviewer,
    outcome: 'overridden',
    reviewedAt: Date.now(),
  });
  expect(host.post).not.toHaveBeenCalled();
});
