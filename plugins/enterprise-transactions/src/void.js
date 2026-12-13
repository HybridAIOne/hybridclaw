/**
 * A void can target only this tenant's own confirmed draft at its original
 * version. The adapter enforces the final compare-and-set. No arbitrary URL,
 * substitute invoice or override of changed documents is supported.
 */
import { WebhookHttpError } from '@hybridaione/hybridclaw/plugin-sdk';
import { checkDestination, digest, validId } from './invoice.js';

export function voidTarget({ origin, tenantId }, body) {
  checkDestination({ origin, tenantId });
  const { idempotencyKey, draftId, version } = body;
  if (
    Object.keys(body).length !== 3 ||
    typeof idempotencyKey !== 'string' ||
    !/^[a-f0-9]{64}$/.test(idempotencyKey) ||
    !validId(draftId) ||
    !validId(version)
  )
    throw new WebhookHttpError(
      400,
      'Expected original idempotency key, draft ID and version.',
    );
  const key = digest(['void', idempotencyKey, draftId, version]);
  return {
    tenantId,
    origin,
    original: { idempotencyKey, draftId, version },
    idempotencyKey: key,
    approvalDigest: key,
  };
}

export function originalAmounts(db, { origin, tenantId, original }) {
  const { idempotencyKey, draftId, version } = original;
  const row = db
    .prepare(`
    SELECT * FROM invoice_writes WHERE idempotency_key = ? AND tenant_id = ? AND origin = ?
    AND operation = 'create' AND state = 'confirmed' AND draft_id = ? AND version = ?
  `)
    .get(idempotencyKey, tenantId, origin, draftId, version);
  if (!row) throw new WebhookHttpError(409, 'No matching confirmed draft.');
  return {
    issueDate: row.issue_date,
    currency: row.currency,
    totalMinor: row.amount_minor,
  };
}
