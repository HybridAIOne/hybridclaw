/**
 * The unique, committed claim precedes I/O. There is deliberately no lease
 * or takeover. The review case commits with its claim and remains open
 * across a crash, including after a remote commit. Claim and receipt
 * transitions must each commit with their authenticated trace.
 */
import { hash } from 'node:crypto';
import { WebhookHttpError } from '@hybridaione/hybridclaw/plugin-sdk';
import { finishEvidence } from './evidence.js';
import { openLedger, recordCase } from './exceptions.js';

export async function executeOnce(config, preview, send) {
  const { idempotencyKey, approvalDigest, invoice, rules } = preview;
  const db = openLedger();
  try {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS invoice_writes (
        idempotency_key TEXT PRIMARY KEY,
        payload_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('claimed', 'confirmed', 'uncertain')),
        draft_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK((state = 'confirmed') = (draft_id IS NOT NULL))
      ) STRICT;
    `);
    const now = Date.now();
    const claim = db
      .prepare(`
      INSERT INTO invoice_writes (idempotency_key, payload_hash, state, created_at, updated_at)
      VALUES (?, ?, 'claimed', ?, ?) ON CONFLICT(idempotency_key) DO NOTHING
    `)
      .run(idempotencyKey, approvalDigest, now, now);
    if (!claim.changes) {
      const row = db
        .prepare('SELECT * FROM invoice_writes WHERE idempotency_key = ?')
        .get(idempotencyKey);
      if (row.payload_hash !== approvalDigest) {
        recordCase(db, config, 'source_conflict', invoice, rules);
        db.exec('COMMIT');
        throw new WebhookHttpError(
          409,
          'Source document already claimed with different content or destination.',
        );
      }
      db.exec('COMMIT');
      return {
        idempotencyKey,
        state: row.state,
        ...(row.draft_id && { draftId: row.draft_id }),
      };
    }

    const caseId = recordCase(db, config, 'write_unconfirmed', invoice, rules);
    db.exec('COMMIT');
    let draftId = null;
    try {
      draftId = await send();
    } catch {
      // Even a transport error can follow a successful remote commit.
    }
    const state = draftId ? 'confirmed' : 'uncertain';
    db.exec('BEGIN IMMEDIATE');
    const completedAt = Date.now();
    const result = db
      .prepare(`
      UPDATE invoice_writes SET state = ?, draft_id = ?, updated_at = ?
      WHERE idempotency_key = ? AND state = 'claimed'
    `)
      .run(state, draftId, completedAt, idempotencyKey);
    if (!result.changes) throw new Error('Claim unavailable.');
    finishEvidence(db, config, caseId, state, {
      completedAt,
      dispatchState: state,
      receiptSha256: draftId ? hash('sha256', draftId) : null,
    });
    if (draftId)
      db.prepare(
        "UPDATE invoice_reviews SET state='confirmed' WHERE case_id=? AND state='open'",
      ).run(caseId);
    db.exec('COMMIT');
    return { idempotencyKey, state, ...(draftId && { draftId }) };
  } finally {
    db.close();
  }
}
