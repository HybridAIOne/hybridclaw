/**
 * The committed claim is also the daily, rate and concurrency reservation.
 * No lock spans a network await. A crash can strand a claim, including after
 * a remote commit, so there is no lease, automatic refund or retry.
 */
import { hash } from 'node:crypto';
import { WebhookHttpError } from '@hybridaione/hybridclaw/plugin-sdk';
import { finishEvidence } from './evidence.js';
import { openLedger, queueFailure, recordCase } from './exceptions.js';
import { checkLimits, readPeriod, requireFreshPeriod } from './guardrails.js';
import { originalAmounts } from './void.js';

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
    if (duplicate) return { duplicate };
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
      original
        ? 'void'
        : request.delegation.mode === 'human-only'
          ? 'handoff'
          : 'create',
      tenantId,
      origin,
      invoice.currency,
      invoice.totalMinor,
      invoice.issueDate,
    );
    const caseId = recordCase(
      db,
      {
        ...config,
        approvalDigest,
        periodVersionSha256: hash('sha256', period.version),
        call: original
          ? 'POST /v1/invoice-drafts/{draftId}/void'
          : request.delegation.mode === 'human-only'
            ? 'POST /v1/invoice-drafts/handoffs'
            : 'POST /v1/invoice-drafts',
      },
      'write_unconfirmed',
      invoice,
      request.rules,
      idempotencyKey,
    );
    db.exec('COMMIT');
    return { caseId };
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}

export async function executeOnce(config, access, send) {
  const { preview: request, token } = access;
  const db = openLedger();
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS invoice_writes (
        idempotency_key TEXT PRIMARY KEY,
        payload_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('claimed', 'confirmed', 'uncertain')),
        draft_id TEXT,
        version TEXT,
        operation TEXT NOT NULL CHECK(operation IN ('create','void','handoff')),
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
    if (request.original) request.invoice = originalAmounts(db, request);
    const { idempotencyKey } = request;
    const existing = replay(db, request);
    if (existing) return existing;
    const period = await readPeriod(request, token);
    const { duplicate, caseId } = reserve(db, request, config, period);
    if (duplicate) return duplicate;

    let receipt = null;
    try {
      requireFreshPeriod(period, Date.now());
      receipt = await send({ ...access, periodVersion: period.version });
    } catch {
      // Even a transport error can follow a successful remote commit.
    }
    const state = receipt ? 'confirmed' : 'uncertain';
    db.exec('BEGIN IMMEDIATE');
    const completedAt = Date.now();
    const result = db
      .prepare(`
      UPDATE invoice_writes SET state = ?, draft_id = ?, version = ?, updated_at = ?
      WHERE idempotency_key = ? AND state = 'claimed'
    `)
      .run(
        state,
        receipt?.draftId ?? null,
        receipt?.version ?? null,
        completedAt,
        idempotencyKey,
      );
    if (!result.changes) throw new Error('Claim unavailable.');
    finishEvidence(db, config, caseId, state, {
      completedAt,
      dispatchState: state,
      receiptSha256: receipt ? hash('sha256', receipt.draftId) : null,
      receiptVersionSha256: receipt ? hash('sha256', receipt.version) : null,
    });
    if (receipt)
      db.prepare(
        "UPDATE invoice_reviews SET state='confirmed' WHERE case_id=? AND state='open'",
      ).run(caseId);
    db.exec('COMMIT');
    return { idempotencyKey, state, ...receipt };
  } catch (error) {
    if (
      error instanceof WebhookHttpError &&
      error.statusCode === 409 &&
      !request.original
    )
      queueFailure(config, 'source_conflict', request.invoice, request.rules);
    throw error;
  } finally {
    db.close();
  }
}
