/**
 * The committed claim is also the daily, rate and concurrency reservation.
 * No lock spans a network await. A crash can strand a claim, including after
 * a remote commit, so there is no lease, automatic refund or retry.
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, WebhookHttpError } from '@hybridaione/hybridclaw/plugin-sdk';
import { checkLimits, readPeriod, requireFreshPeriod } from './guardrails.js';
import { voidRequest } from './void.js';

function replay(db, { idempotencyKey, approvalDigest }) {
  const row = db
    .prepare('SELECT * FROM invoice_writes WHERE idempotency_key = ?')
    .get(idempotencyKey);
  if (!row) return null;
  if (row.payload_hash !== approvalDigest)
    throw new WebhookHttpError(
      409,
      'Source document already claimed with different content or destination.',
    );
  return {
    idempotencyKey,
    state: row.state,
    ...(row.draft_id && { draftId: row.draft_id, version: row.version }),
  };
}

function reserve(db, request, config, period) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const duplicate = replay(db, request);
    if (duplicate) return duplicate;
    const {
      idempotencyKey,
      approvalDigest,
      tenantId,
      origin,
      invoice,
      original,
    } = request;
    const now = Date.now();
    requireFreshPeriod(period, now);
    checkLimits(db, request, config, now);
    db.prepare(`
      INSERT INTO invoice_writes (idempotency_key,payload_hash,state,created_at,updated_at,
        operation,tenant_id,origin,currency,amount_minor,issue_date)
      VALUES (?,?,'claimed',?,?,?,?,?,?,?,?)
    `).run(
      idempotencyKey,
      approvalDigest,
      now,
      now,
      original ? 'void' : 'create',
      tenantId,
      origin,
      invoice.currency,
      invoice.totalMinor,
      invoice.issueDate,
    );
    db.exec('COMMIT');
    return null;
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}

export async function executeOnce(
  { preview, voidReceipt, config, token },
  send,
) {
  const db = new DatabaseSync(
    path.join(DATA_DIR, 'enterprise-transactions.sqlite'),
  );
  try {
    db.exec(`
      PRAGMA synchronous = FULL;
      -- 2026-12-13 implementation choice: bound writer contention to 5s, then fail closed.
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS invoice_writes (
        idempotency_key TEXT PRIMARY KEY,
        payload_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('claimed', 'confirmed', 'uncertain')),
        draft_id TEXT,
        version TEXT,
        operation TEXT NOT NULL CHECK(operation IN ('create','void')),
        tenant_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        currency TEXT NOT NULL,
        amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
        issue_date TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK((state = 'confirmed') = (draft_id IS NOT NULL)),
        CHECK((state = 'confirmed') = (version IS NOT NULL))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS invoice_daily ON invoice_writes(tenant_id,currency,created_at);
      CREATE INDEX IF NOT EXISTS invoice_pending ON invoice_writes(origin) WHERE state <> 'confirmed';
      CREATE INDEX IF NOT EXISTS invoice_target ON invoice_writes(origin,created_at);
    `);
    const request = preview ?? voidRequest(db, config, voidReceipt);
    const { idempotencyKey } = request;
    const existing = replay(db, request);
    if (existing) return existing;
    const period = await readPeriod(request, token);
    const duplicate = reserve(db, request, config, period);
    if (duplicate) return duplicate;

    let receipt = null;
    try {
      requireFreshPeriod(period, Date.now());
      receipt = await send(request, token, period.version);
    } catch {
      // Even a transport error can follow a successful remote commit.
    }
    const state = receipt ? 'confirmed' : 'uncertain';
    const result = db
      .prepare(`
      UPDATE invoice_writes SET state = ?, draft_id = ?, version = ?, updated_at = ?
      WHERE idempotency_key = ? AND state = 'claimed'
    `)
      .run(
        state,
        receipt?.draftId ?? null,
        receipt?.version ?? null,
        Date.now(),
        idempotencyKey,
      );
    if (!result.changes) throw new Error('Claim unavailable.');
    return { idempotencyKey, state, ...receipt };
  } finally {
    db.close();
  }
}
