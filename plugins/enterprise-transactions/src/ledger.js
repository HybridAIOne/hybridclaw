/**
 * The unique, committed claim precedes I/O. There is deliberately no lease
 * or takeover. A crash can strand a claim, including after a remote commit.
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, WebhookHttpError } from '@hybridaione/hybridclaw/plugin-sdk';

export function openLedger() {
  return new DatabaseSync(
    path.join(DATA_DIR, 'enterprise-transactions.sqlite'),
  );
}

export async function executeOnce({ idempotencyKey, approvalDigest }, send) {
  const db = openLedger();
  try {
    db.exec(`
      PRAGMA synchronous = FULL;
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
      if (row.payload_hash !== approvalDigest)
        throw new WebhookHttpError(
          409,
          'Source document already claimed with different content or destination.',
        );
      return {
        idempotencyKey,
        state: row.state,
        ...(row.draft_id && { draftId: row.draft_id }),
      };
    }

    let draftId = null;
    try {
      draftId = await send();
    } catch {
      // Even a transport error can follow a successful remote commit.
    }
    const state = draftId ? 'confirmed' : 'uncertain';
    const result = db
      .prepare(`
      UPDATE invoice_writes SET state = ?, draft_id = ?, updated_at = ?
      WHERE idempotency_key = ? AND state = 'claimed'
    `)
      .run(state, draftId, Date.now(), idempotencyKey);
    if (!result.changes) throw new Error('Claim unavailable.');
    return { idempotencyKey, state, ...(draftId && { draftId }) };
  } finally {
    db.close();
  }
}
