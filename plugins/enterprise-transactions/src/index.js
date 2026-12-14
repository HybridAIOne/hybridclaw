/**
 * Only the RBAC-protected approval route can reach the draft adapter.
 * Tool calls, including from autonomous sessions, can queue failed validations.
 */
import {
  fetchPublicHttps,
  readWebhookJsonBody,
  sendWebhookJson,
  WebhookHttpError,
} from '@hybridaione/hybridclaw/plugin-sdk';
import { queueFailure, reviewPreview } from './exceptions.js';
import { InvoiceError, invoiceSchema, validId } from './invoice.js';
import { executeOnce } from './ledger.js';
import { registerReviewRoutes } from './review-routes.js';

const id = 'enterprise-transactions';

function serviceToken(api, { tenantId, origin }) {
  try {
    const service = JSON.parse(
      api.getCredential('ENTERPRISE_TRANSACTIONS_SERVICE'),
    );
    if (
      service?.tenantId === tenantId &&
      service.origin === origin &&
      typeof service.token === 'string' &&
      /^[A-Za-z0-9._~+/-]+=*$/.test(service.token)
    )
      return service.token;
  } catch {
    // Parsing errors may include fragments of the secret.
  }
  throw new WebhookHttpError(
    403,
    'Draft service credential unavailable for this destination.',
  );
}

async function createDraft(
  { origin, tenantId, invoice, idempotencyKey },
  token,
) {
  const response = await fetchPublicHttps(`${origin}/v1/invoice-drafts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ tenantId, invoice }),
    maxBytes: 4096,
  });
  if (![200, 201].includes(response.status)) return null;
  const receipt = await response.json();
  if (
    receipt?.status !== 'draft' ||
    !validId(receipt.draftId) ||
    receipt.draftId.includes(token)
  )
    return null;
  return receipt.draftId;
}

async function readBody(req) {
  if (
    req.headers['content-type']?.split(';')[0].trim().toLowerCase() !==
    'application/json'
  ) {
    throw new WebhookHttpError(415, 'Expected application/json.');
  }
  return readWebhookJsonBody(req, {
    maxBytes: 128 * 1024,
    requireObject: true,
    tooLargeMessage: 'Invoice too large.',
    invalidJsonMessage: 'Invalid invoice JSON.',
  });
}

async function approve(api, body) {
  if (api.pluginConfig.writesEnabled !== true)
    throw new WebhookHttpError(403, 'Draft writes disabled.');
  const preview = reviewPreview(api.pluginConfig, body.invoice);
  if (
    Object.keys(body).length !== 2 ||
    body.approvalDigest !== preview.approvalDigest
  ) {
    queueFailure(
      api.pluginConfig,
      'approval_mismatch',
      preview.invoice,
      preview.rules,
    );
    throw new WebhookHttpError(
      409,
      'Review the exact invoice and destination before approval.',
    );
  }
  const token = serviceToken(api, preview);
  return executeOnce(api.pluginConfig, preview, () =>
    createDraft(preview, token),
  );
}

export default {
  id,
  kind: 'tool',
  register(api) {
    api.registerTool({
      name: 'enterprise_invoice_preview',
      description:
        'Validate draft invoice fields and compute line totals. Preview only. An administrator must compare the source and approve separately.',
      parameters: invoiceSchema,
      handler: (raw) => reviewPreview(api.pluginConfig, raw).invoice,
    });

    registerReviewRoutes(api, id, readBody);
    for (const [action, handle] of Object.entries({
      preview: (body) => reviewPreview(api.pluginConfig, body),
      approve: (body) => approve(api, body),
    })) {
      api.registerAdminRoute({
        method: 'POST',
        path: `/api/admin/${id}/${action}`,
        rbacAction: 'admin.enterprise-transactions.approve',
        async handler({ req, res }) {
          try {
            const body = await readBody(req).catch((error) => {
              queueFailure(api.pluginConfig, 'invalid_request');
              throw error;
            });
            const result = await handle(body);
            sendWebhookJson(
              res,
              result.state && result.state !== 'confirmed' ? 409 : 200,
              result,
            );
          } catch (error) {
            if (error instanceof WebhookHttpError) throw error;
            if (error instanceof InvoiceError)
              throw new WebhookHttpError(400, error.message);
            throw new WebhookHttpError(
              503,
              'Ledger unavailable. Reconcile before further action.',
            );
          }
        },
      });
    }
  },
};
