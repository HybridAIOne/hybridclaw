/**
 * Staging creates only a review in the business system. No code path here
 * can submit it. Completion requires an independently authenticated event
 * from that system and a durable, immutable receipt for this exact review.
 */
import { WebhookHttpError } from '@hybridaione/hybridclaw/plugin-sdk';
import { openLedger } from './exceptions.js';
import { requestInvoice } from './identity.js';
import { digest, validId } from './invoice.js';

function conflict() {
  throw new WebhookHttpError(409, 'Human handoff not verified.');
}

function withJournal(run) {
  const db = openLedger();
  try {
    db.exec(`
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS invoice_delegations (
        approval_digest TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        human_hash TEXT NOT NULL,
        service_hash TEXT NOT NULL,
        version_hash TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('draft', 'human-only')),
        bound_at INTEGER NOT NULL,
        handoff_id TEXT UNIQUE,
        receipt_hash TEXT UNIQUE,
        verified_at INTEGER,
        CHECK ((receipt_hash IS NULL) = (verified_at IS NULL))
      ) STRICT;
    `);
    return run(db);
  } finally {
    db.close();
  }
}

// The same source cannot switch from a staged human decision to an API
// write, even if a later policy read changes or a staging reply was lost.
export function bindDelegation({
  delegation,
  tenantId,
  approvalDigest,
  idempotencyKey,
}) {
  withJournal((db) => {
    db.prepare(`
      INSERT INTO invoice_delegations (approval_digest, idempotency_key, human_hash,
        service_hash, version_hash, mode, bound_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(
      approvalDigest,
      idempotencyKey,
      digest([tenantId, delegation.humanId]),
      digest([tenantId, delegation.servicePrincipalId]),
      digest(delegation.sourceVersion),
      delegation.mode,
      Date.now(),
    );
    if (
      !db
        .prepare(
          'SELECT 1 FROM invoice_delegations WHERE approval_digest = ? AND idempotency_key = ?',
        )
        .get(approvalDigest, idempotencyKey)
    ) {
      throw new WebhookHttpError(
        409,
        'Source document already bound to another review.',
      );
    }
  });
}

export async function stageHandoff(access) {
  const { preview, token } = access;
  const { origin, approvalDigest } = preview;
  const result = await requestInvoice(access, '/handoffs');
  const { handoffId } = result;
  if (
    result.status !== 'pending' ||
    !validId(handoffId) ||
    handoffId.includes(token)
  )
    conflict();
  withJournal((db) => {
    const saved = db
      .prepare(`
      UPDATE invoice_delegations SET handoff_id = ?
      WHERE approval_digest = ? AND receipt_hash IS NULL AND (handoff_id IS NULL OR handoff_id = ?)
    `)
      .run(handoffId, approvalDigest, handoffId);
    if (!saved.changes) conflict();
  });
  return {
    status: 'pending',
    approvalDigest,
    url: `${origin}/invoice-reviews/${handoffId}`,
  };
}

export async function verifyHandoff(access) {
  const { preview, token } = access;
  const { approvalDigest, delegation, invoice } = preview;
  const row = withJournal((db) =>
    db
      .prepare(
        'SELECT handoff_id FROM invoice_delegations WHERE approval_digest = ?',
      )
      .get(approvalDigest),
  );
  if (!row?.handoff_id) conflict();
  const result = await requestInvoice(
    access,
    '/handoffs/status',
    row.handoff_id,
  );
  if (
    result.handoffId !== row.handoff_id ||
    result.status !== 'completed' ||
    result.actorType !== 'human' ||
    result.completedBy !== delegation.humanId ||
    result.sourceDocumentId !== invoice.sourceDocumentId ||
    result.customerId !== invoice.customerId ||
    !validId(result.receiptId) ||
    result.receiptId.includes(token)
  )
    conflict();
  const receiptHash = digest([
    preview.origin,
    preview.tenantId,
    result.receiptId,
  ]);
  withJournal((db) => {
    const saved = db
      .prepare(`
      UPDATE invoice_delegations SET receipt_hash = ?, verified_at = COALESCE(verified_at, ?)
      WHERE approval_digest = ? AND handoff_id = ? AND (receipt_hash IS NULL OR receipt_hash = ?)
    `)
      .run(
        receiptHash,
        Date.now(),
        approvalDigest,
        row.handoff_id,
        receiptHash,
      );
    if (!saved.changes) conflict();
  });
  return { status: 'completed', approvalDigest, receiptHash };
}
