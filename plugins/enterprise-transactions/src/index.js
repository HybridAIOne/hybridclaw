/**
 * Only the RBAC-protected approval and void routes can mutate drafts.
 * Tool calls, including from autonomous sessions, only validate input.
 */
import {
  fetchPublicHttps,
  readWebhookJsonBody,
  sendWebhookJson,
  WebhookHttpError,
} from '@hybridaione/hybridclaw/plugin-sdk';
import { requireWritable } from './guardrails.js';
import {
  InvoiceError,
  invoiceSchema,
  previewInvoice,
  validateInvoice,
  validId,
} from './invoice.js';
import { executeOnce } from './ledger.js';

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

async function dispatchDraft(
  { origin, tenantId, invoice, idempotencyKey, original },
  token,
  periodVersion,
) {
  const suffix = original ? `/${original.draftId}/void` : '';
  const response = await fetchPublicHttps(
    `${origin}/v1/invoice-drafts${suffix}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'If-Period-Version': periodVersion,
        ...(original && { 'If-Match': `"${original.version}"` }),
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(
        original
          ? { tenantId, originalKey: original.idempotencyKey }
          : { tenantId, invoice },
      ),
      maxBytes: 4096,
    },
  );
  if (![200, 201].includes(response.status)) return null;
  const receipt = await response.json();
  if (
    receipt?.status !== (original ? 'void' : 'draft') ||
    !validId(receipt.version) ||
    receipt.version.includes(token) ||
    (original &&
      (original.draftId !== receipt.draftId ||
        original.version === receipt.version)) ||
    !validId(receipt.draftId) ||
    receipt.draftId.includes(token)
  )
    return null;
  return { draftId: receipt.draftId, version: receipt.version };
}

function writableConfig(api) {
  if (api.pluginConfig.writesEnabled !== true)
    throw new WebhookHttpError(403, 'Draft writes disabled.');
  requireWritable();
  return api.pluginConfig;
}

async function voidDraft(api, body) {
  const config = writableConfig(api);
  return executeOnce(
    { voidReceipt: body, config, token: serviceToken(api, config) },
    dispatchDraft,
  );
}

async function approve(api, body) {
  const config = writableConfig(api);
  const preview = previewInvoice(api.pluginConfig, body.invoice);
  if (
    Object.keys(body).length !== 2 ||
    body.approvalDigest !== preview.approvalDigest
  ) {
    throw new WebhookHttpError(
      409,
      'Review the exact invoice and destination before approval.',
    );
  }
  const token = serviceToken(api, preview);
  return executeOnce({ preview, config, token }, dispatchDraft);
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
      handler: validateInvoice,
    });

    for (const [action, handle] of Object.entries({
      preview: (body) => previewInvoice(api.pluginConfig, body),
      approve: (body) => approve(api, body),
      void: (body) => voidDraft(api, body),
    })) {
      api.registerAdminRoute({
        method: 'POST',
        path: `/api/admin/${id}/${action}`,
        rbacAction: 'admin.enterprise-transactions.approve',
        async handler({ req, res }) {
          if (
            req.headers['content-type']?.split(';')[0].trim().toLowerCase() !==
            'application/json'
          ) {
            throw new WebhookHttpError(415, 'Expected application/json.');
          }
          const body = await readWebhookJsonBody(req, {
            maxBytes: 128 * 1024,
            requireObject: true,
            tooLargeMessage: 'Invoice too large.',
            invalidJsonMessage: 'Invalid invoice JSON.',
          });
          try {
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
