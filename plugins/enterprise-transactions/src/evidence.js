/**
 * A case and its authenticated evidence commit together. The protected trace
 * contains references and digests only. Expiry never releases a write claim.
 */
import { createHmac, hash } from 'node:crypto';

const day = 86_400_000;

export function evidenceSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS invoice_evidence (
      case_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, created_at INTEGER NOT NULL,
      mode TEXT NOT NULL, cost INTEGER, outcome TEXT NOT NULL,
      trace TEXT, trace_hash TEXT NOT NULL, mac TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS evidence_window ON invoice_evidence(tenant_id,created_at);
    CREATE TABLE IF NOT EXISTS invoice_alerts (
      tenant_id TEXT PRIMARY KEY, active TEXT NOT NULL
    ) STRICT;
  `);
}

export function evidenceContext(api, actorSha256) {
  const config = api.pluginConfig;
  const { traceDays, metricDays, responder, thresholds } = config;
  const rate = (v) => Number.isFinite(v) && v >= 0 && v <= 1;
  if (
    !Number.isSafeInteger(day * metricDays) ||
    !Number.isSafeInteger(traceDays) ||
    traceDays < 1 ||
    metricDays < traceDays ||
    !Number.isSafeInteger(metricDays) ||
    typeof responder !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(responder) ||
    !rate(thresholds?.exceptionRate) ||
    !rate(thresholds.overrideRate) ||
    !rate(thresholds.autonomousSuccessRate) ||
    !Number.isSafeInteger(thresholds.costMicrosUsd) ||
    thresholds.costMicrosUsd < 0 ||
    !['manual', 'autonomous'].includes(config.submissionMode)
  ) {
    throw new Error('Invalid evidence policy.');
  }
  const key = api.getCredential('TOOL_ONLY__ENTERPRISE_TRANSACTIONS__EVIDENCE');
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))
    throw new Error('Missing evidence key.');
  const now = Date.now();
  return {
    ...config,
    actorSha256,
    key: Buffer.from(key, 'hex'),
    traceCutoff: now - day * traceDays,
    metricCutoff: now - day * metricDays,
  };
}

function seal(key, row) {
  const { case_id, tenant_id, created_at, mode, cost, outcome, trace_hash } =
    row;
  return createHmac('sha256', key)
    .update(
      JSON.stringify([
        case_id,
        tenant_id,
        created_at,
        mode,
        cost,
        outcome,
        trace_hash,
      ]),
    )
    .digest('hex');
}

function check(context, row) {
  if (
    !row ||
    row.tenant_id !== context.tenantId ||
    seal(context.key, row) !== row.mac ||
    (row.trace === null
      ? row.created_at > context.traceCutoff
      : hash('sha256', row.trace) !== row.trace_hash)
  )
    throw new Error('Invalid transaction evidence.');
}

export function beginEvidence(
  db,
  context,
  id,
  created,
  code,
  invoice,
  rules,
  idempotencyKey,
) {
  const { run, actorSha256, tenantId, submissionMode, approvalDigest } =
    context;
  const dispatch = code === 'write_unconfirmed';
  const trace = JSON.stringify({
    actorSha256,
    idempotencyKey,
    invoiceSha256: hash('sha256', JSON.stringify(invoice ?? null)),
    rulesSha256: rules?.sha256 ?? null,
    code,
    ...(dispatch && {
      run,
      approvalDigest,
      call: context.call,
      periodVersionSha256: context.periodVersionSha256,
    }),
  });
  const row = {
    case_id: id,
    tenant_id: tenantId,
    created_at: created,
    mode: submissionMode,
    cost: run?.costMicrosUsd ?? null,
    outcome: dispatch ? 'claimed' : 'blocked',
    trace_hash: hash('sha256', trace),
  };
  db.prepare('INSERT INTO invoice_evidence VALUES (?,?,?,?,?,?,?,?,?)').run(
    id,
    tenantId,
    created,
    row.mode,
    row.cost,
    row.outcome,
    trace,
    row.trace_hash,
    seal(context.key, row),
  );
}

export function finishEvidence(db, context, id, outcome, details) {
  const row = db
    .prepare('SELECT * FROM invoice_evidence WHERE tenant_id=? AND case_id=?')
    .get(context.tenantId, id);
  check(context, row);
  row.outcome = outcome;
  if (row.trace !== null) {
    row.trace = JSON.stringify({ ...JSON.parse(row.trace), ...details });
    row.trace_hash = hash('sha256', row.trace);
  }
  db.prepare(
    'UPDATE invoice_evidence SET outcome=?,trace=?,trace_hash=?,mac=? WHERE case_id=?',
  ).run(outcome, row.trace, row.trace_hash, seal(context.key, row), id);
}

export function expire(db, context) {
  db.exec('PRAGMA secure_delete=ON');
  db.prepare(
    'DELETE FROM invoice_evidence WHERE tenant_id=? AND created_at<=?',
  ).run(context.tenantId, context.metricCutoff);
  db.prepare(
    'UPDATE invoice_evidence SET trace=NULL WHERE tenant_id=? AND created_at<=? AND trace IS NOT NULL',
  ).run(context.tenantId, context.traceCutoff);
}

// No writes or adapter dependency. This can operate on a read-only backup.
export function replay(db, context, id) {
  const row = db
    .prepare(`
    SELECT * FROM invoice_evidence WHERE tenant_id=? AND
      (case_id=? OR case_id=(SELECT case_id FROM invoice_reviews
        WHERE tenant_id=? AND idempotency_key=? AND code='write_unconfirmed'))
  `)
    .get(context.tenantId, id, context.tenantId, id);
  if (!row || row.created_at <= context.traceCutoff) return null;
  check(context, row);
  const trace = JSON.parse(row.trace);
  if (trace.call) {
    const write = db
      .prepare('SELECT * FROM invoice_writes WHERE idempotency_key=?')
      .get(trace.idempotencyKey);
    if (
      !write ||
      write.payload_hash !== trace.approvalDigest ||
      write.state !== (trace.dispatchState ?? 'claimed') ||
      (write.draft_id ? hash('sha256', write.draft_id) : null) !==
        (trace.receiptSha256 ?? null) ||
      (trace.completedAt && write.updated_at !== trace.completedAt)
    ) {
      throw new Error('Ledger disagrees with transaction evidence.');
    }
  }
  return {
    caseId: row.case_id,
    createdAt: row.created_at,
    mode: row.mode,
    outcome: row.outcome,
    ...trace,
  };
}

export function measure(db, context) {
  let total = 0,
    pending = 0,
    exceptions = 0,
    overrides = 0,
    autonomous = 0,
    successes = 0,
    missingAutonomousCost = 0,
    missingCost = 0,
    cost = 0;
  const rows = db
    .prepare(`
    SELECT e.* FROM invoice_reviews r LEFT JOIN invoice_evidence e
      ON r.case_id=e.case_id AND e.tenant_id=r.tenant_id AND e.created_at=r.created_at
    WHERE r.tenant_id=? AND r.created_at>?
  `)
    .iterate(context.tenantId, context.metricCutoff);
  for (const row of rows) {
    check(context, row);
    if (row.outcome === 'claimed') {
      pending++;
      continue;
    }
    total++;
    if (row.outcome !== 'confirmed') exceptions++;
    if (row.outcome === 'overridden') overrides++;
    if (row.mode === 'autonomous') {
      autonomous++;
      if (row.cost === null) missingAutonomousCost++;
      if (row.outcome === 'confirmed') successes++;
    }
    if (row.cost === null) missingCost++;
    else cost += row.cost;
  }
  if (!Number.isSafeInteger(cost)) throw new Error('Cost overflow.');
  return {
    total,
    pending,
    exceptions,
    overrides,
    autonomous,
    successes,
    missingCost,
    missingAutonomousCost,
    knownCostMicrosUsd: cost,
    exceptionRate: total ? exceptions / total : null,
    overrideRate: total ? overrides / total : null,
    autonomousSuccessRate: autonomous ? successes / autonomous : null,
    costMicrosUsd: total && !missingCost ? cost / total : null,
    knownMeanMicrosUsd:
      total > missingCost ? cost / (total - missingCost) : null,
  };
}
