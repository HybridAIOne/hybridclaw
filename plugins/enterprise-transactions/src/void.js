/**
 * A void can target only this tenant's own confirmed draft at its original
 * version. The adapter enforces the final compare-and-set. No arbitrary URL,
 * substitute invoice or override of changed documents is supported.
 */
import { createHash } from 'node:crypto';
import { WebhookHttpError } from '@hybridaione/hybridclaw/plugin-sdk';
import { validId } from './invoice.js';

export function voidRequest(db, { origin, tenantId }, body) {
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
  const row = db
    .prepare(`
    SELECT * FROM invoice_writes WHERE idempotency_key = ? AND tenant_id = ? AND origin = ?
    AND operation = 'create' AND state = 'confirmed' AND draft_id = ? AND version = ?
  `)
    .get(idempotencyKey, tenantId, origin, draftId, version);
  if (!row) throw new WebhookHttpError(409, 'No matching confirmed draft.');
  const key = createHash('sha256')
    .update(JSON.stringify(['void', idempotencyKey, draftId, version]))
    .digest('hex');
  return {
    tenantId,
    origin,
    invoice: {
      issueDate: row.issue_date,
      currency: row.currency,
      totalMinor: row.amount_minor,
    },
    original: { idempotencyKey, draftId, version },
    idempotencyKey: key,
    approvalDigest: key,
  };
}
