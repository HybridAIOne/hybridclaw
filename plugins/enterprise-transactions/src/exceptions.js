/**
 * A case holds only a protected document key and bounded invoice facts.
 * Every unconfirmed dispatch starts with a durable case in its claim transaction.
 * Closing a case never changes the write ledger or calls the adapter.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, WebhookHttpError } from '@hybridaione/hybridclaw/plugin-sdk';
import { beginEvidence, evidenceSchema } from './evidence.js';
import {
  digest,
  InvoiceError,
  invoiceKey,
  invoiceSchema,
  previewInvoice,
  validId,
} from './invoice.js';
import { evaluateRules, termDays } from './rules.js';

const reasons = {
  release_denied: 'Verify the runner attestation, release pins and coverage.',
  invalid_request: 'Check the request format.',
  invalid_invoice: 'Verify the invoice fields and totals against the source.',
  rules_unavailable: 'Check the installed rules and configured digest.',
  rules_invalid: 'Correct the rule table and tenant binding.',
  currency_unlisted: 'No rule permits this currency.',
  total_limit: 'Invoice exceeds the currency limit.',
  term_limit: 'Payment term exceeds the currency limit.',
  approval_mismatch: 'Review the current proposal and rules.',
  source_conflict: 'Reconcile the existing claim for this source.',
  write_unconfirmed:
    'Reconcile with the draft service before closing. Do not retry.',
};

export function openLedger(readOnly = false) {
  const db = new DatabaseSync(
    path.join(DATA_DIR, 'enterprise-transactions.sqlite'),
    { readOnly },
  );
  if (readOnly) return db;
  try {
    db.exec(`
      -- Plugin default (2026-12-13): bound lock contention to 3s. No background retries.
      PRAGMA busy_timeout = 3000;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS invoice_reviews (
        case_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, idempotency_key TEXT,
        code TEXT NOT NULL, owner TEXT NOT NULL, created_at INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','dismissed','overridden','confirmed')),
        rule_revision TEXT, rule_sha256 TEXT, proposed TEXT NOT NULL,
        reviewer TEXT, reviewed_at INTEGER, corrected TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS invoice_queue ON invoice_reviews(tenant_id,state,case_id);
    `);
    evidenceSchema(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// Keep keys in canonical order for the shadow harness payload digest.
export function summary(invoice) {
  const { currency, totalMinor, lines } = invoice ?? {};
  return {
    currency: invoiceSchema.properties.currency.enum.includes(currency)
      ? currency
      : null,
    lineCount:
      Array.isArray(lines) &&
      lines.length <= invoiceSchema.properties.lines.maxItems
        ? lines.length
        : null,
    termDays: termDays(invoice ?? {}),
    totalMinor:
      Number.isSafeInteger(totalMinor) && totalMinor > 0 ? totalMinor : null,
  };
}

export function recordCase(db, context, code, invoice, rules, operationKey) {
  const { tenantId, reviewOwner } = context;
  if (!validId(tenantId) || !validId(reviewOwner))
    throw new InvoiceError('Configure tenant and review owner.');
  const key =
    operationKey ??
    (validId(invoice?.sourceDocumentId)
      ? invoiceKey(tenantId, invoice.sourceDocumentId)
      : null);
  // A malformed HTTP envelope has no document to correlate across attempts.
  const id = digest([
    ...(operationKey ? [operationKey] : []),
    tenantId,
    code,
    code === 'invalid_request' ? randomUUID() : invoice,
    rules?.sha256,
  ]);
  const created = Date.now();
  const result = db
    .prepare(`
    INSERT INTO invoice_reviews
      (case_id,tenant_id,idempotency_key,code,owner,created_at,rule_revision,rule_sha256,proposed)
    VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(case_id) DO NOTHING
  `)
    .run(
      id,
      tenantId,
      key,
      code,
      reviewOwner,
      created,
      rules?.revision ?? null,
      rules?.sha256 ?? null,
      JSON.stringify(summary(invoice)),
    );
  if (!result.changes && code === 'write_unconfirmed')
    throw new Error('Missing claim for existing case.');
  if (result.changes)
    beginEvidence(db, context, id, created, code, invoice, rules, key);
  return id;
}

export function queueFailure(config, code, invoice, rules) {
  let db;
  try {
    db = openLedger();
    db.exec('BEGIN IMMEDIATE');
    recordCase(db, config, code, invoice, rules);
    db.exec('COMMIT');
  } catch {
    // An admin caller must never receive local database errors.
    throw new WebhookHttpError(503, 'Review queue unavailable.');
  } finally {
    db?.close();
  }
}

export function reviewPreview(config, raw) {
  if (!validId(config.reviewOwner))
    throw new InvoiceError('Configure a review owner.');
  let preview;
  try {
    preview = previewInvoice(config, raw);
  } catch (error) {
    if (error instanceof InvoiceError)
      queueFailure(config, 'invalid_invoice', raw);
    throw error;
  }
  const { rules, code } = evaluateRules(config, preview.invoice);
  if (code) {
    queueFailure(config, code, preview.invoice, rules);
    throw new InvoiceError('Invoice requires operator review.');
  }
  return {
    ...preview,
    rules,
    approvalDigest: digest([preview.approvalDigest, rules]),
  };
}

export function listCases(db, tenant, url) {
  const state = url.searchParams.get('state') ?? 'open';
  const after = url.searchParams.get('after') ?? '';
  if (
    !['open', 'dismissed', 'overridden'].includes(state) ||
    (after && !/^[a-f0-9]{64}$/.test(after))
  ) {
    throw new WebhookHttpError(400, 'Invalid case filter.');
  }
  const rows = db
    .prepare(`
    SELECT * FROM invoice_reviews WHERE tenant_id=? AND state=? AND case_id>?
    ORDER BY case_id LIMIT 100
  `)
    .all(tenant, state, after);
  return {
    cases: rows.map(({ proposed, corrected, ...row }) => ({
      ...row,
      reason: reasons[row.code],
      before: JSON.parse(proposed),
      after: JSON.parse(corrected),
    })),
  };
}
