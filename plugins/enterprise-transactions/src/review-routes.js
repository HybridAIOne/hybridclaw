/**
 * Only the gateway's review scope can inspect or resolve cases. An override
 * supplies a regression target, never a new approval or a retry.
 */
import { hash } from 'node:crypto';
import {
  sendWebhookJson,
  WebhookHttpError,
} from '@hybridaione/hybridclaw/plugin-sdk';
import { evidenceContext, finishEvidence } from './evidence.js';
import { listCases, openLedger, summary } from './exceptions.js';
import { requireHuman } from './identity.js';
import {
  digest,
  InvoiceError,
  invoiceKey,
  validateInvoice,
} from './invoice.js';

function review(db, row, body, context) {
  const override = body.action === 'override';
  const reconcile = row.code === 'write_unconfirmed';
  if (row.state !== 'open')
    throw new WebhookHttpError(409, 'Case already closed.');
  if (
    body.reviewer !== row.owner ||
    Object.keys(body).length !== (override ? 3 : 2) ||
    !(reconcile
      ? body.action === 'reconciled'
      : override || body.action === 'dismiss')
  ) {
    throw new WebhookHttpError(400, 'Invalid reviewer or disposition.');
  }
  let corrected = null;
  if (override) {
    const invoice = validateInvoice(body.invoice);
    corrected = JSON.stringify(summary(invoice));
    if (
      row.idempotency_key !==
        invoiceKey(row.tenant_id, invoice.sourceDocumentId) ||
      corrected === row.proposed
    ) {
      throw new WebhookHttpError(
        400,
        'Expected changed facts for the same source.',
      );
    }
  }
  const state = override ? 'overridden' : 'dismissed';
  const reviewedAt = Date.now();
  db.exec('BEGIN IMMEDIATE');
  const result = db
    .prepare(`
    UPDATE invoice_reviews SET state=?, reviewer=?, reviewed_at=?, corrected=?
    WHERE tenant_id=? AND case_id=? AND state='open'
  `)
    .run(
      state,
      body.reviewer,
      reviewedAt,
      corrected,
      row.tenant_id,
      row.case_id,
    );
  if (!result.changes) throw new WebhookHttpError(409, 'Case already closed.');
  if (row.created_at > context.metricCutoff)
    finishEvidence(db, context, row.case_id, state, {
      reviewedAt,
      reviewerSha256: context.actorSha256,
      correctedSha256: corrected ? hash('sha256', corrected) : null,
    });
  db.exec('COMMIT');
  return { state };
}

function regression(row) {
  if (row.state !== 'overridden')
    throw new WebhookHttpError(409, 'No reviewed correction.');
  const caseId = digest(['regression', row.case_id]);
  const action = 'invoice.draft';
  const before = JSON.parse(row.proposed);
  const after = JSON.parse(row.corrected);
  const input = JSON.stringify({ action, code: row.code, before });
  return {
    inputs: [{ caseId, input }],
    outcome: {
      caseId,
      inputSha256: hash('sha256', input),
      action,
      currency: before.currency ?? after.currency,
      amountMinor: before.totalMinor ?? after.totalMinor,
      origin: 'synthetic',
      severity: 'edge',
      human: {
        caseId,
        eventSha256: digest([caseId, row.reviewed_at, row.corrected]),
        verdict: { decision: 'propose', payloadSha256: digest(after) },
      },
    },
  };
}

export function registerReviewRoutes(api, id, readBody) {
  const base = `/api/admin/${id}/exceptions`;
  function register(method, suffix, handle) {
    api.registerAdminRoute({
      method,
      path: base + suffix,
      rbacAction: 'admin.enterprise-transactions.review',
      async handler({ req, res, url, params, actorSha256, hostedSession }) {
        const human = requireHuman(hostedSession, api.pluginConfig);
        if (human !== api.pluginConfig.reviewOwner)
          throw new WebhookHttpError(403, 'Review owner required.');
        res.setHeader('Cache-Control', 'no-store');
        const body = method === 'POST' ? await readBody(req) : null;
        const { tenantId } = api.pluginConfig;
        let db;
        try {
          if (!actorSha256)
            throw new WebhookHttpError(
              403,
              'An authenticated operator is required.',
            );
          db = openLedger();
          sendWebhookJson(
            res,
            200,
            handle(db, tenantId, { url, params, body, actorSha256, human }),
          );
        } catch (error) {
          if (error instanceof WebhookHttpError) throw error;
          if (error instanceof InvoiceError)
            throw new WebhookHttpError(400, error.message);
          throw new WebhookHttpError(503, 'Review queue unavailable.');
        } finally {
          db?.close();
        }
      },
    });
  }

  function find(db, tenant, id) {
    const row = db
      .prepare(
        "SELECT * FROM invoice_reviews WHERE tenant_id=? AND case_id=? AND state <> 'confirmed'",
      )
      .get(tenant, id);
    if (!row) throw new WebhookHttpError(404, 'Unknown case.');
    return row;
  }

  register('GET', '', (db, tenant, { url }) => listCases(db, tenant, url));
  register(
    'POST',
    '/:id/review',
    (db, tenant, { params, body, actorSha256, human }) => {
      const row = find(db, tenant, params.id);
      if (row.owner !== human)
        throw new WebhookHttpError(403, 'Review owner required.');
      return review(db, row, body, evidenceContext(api, actorSha256));
    },
  );
  register('GET', '/:id/regression', (db, tenant, { params }) =>
    regression(find(db, tenant, params.id)),
  );
}
