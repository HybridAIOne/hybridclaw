/**
 * Only the RBAC-protected approval route can reach the draft adapter.
 * The model sees arithmetic only. Autonomous approvals also require the
 * pinned shadow decision and a signed attestation over the exact preview.
 */
import {
  fetchPublicHttps,
  readWebhookJsonBody,
  sendWebhookJson,
  WebhookHttpError,
} from '@hybridaione/hybridclaw/plugin-sdk';
import { evidenceContext } from './evidence.js';
import { queueFailure, reviewPreview } from './exceptions.js';
import {
  arithmeticSchema,
  InvoiceError,
  previewAmounts,
  validId,
} from './invoice.js';
import { executeOnce } from './ledger.js';
import { registerMonitor } from './monitor.js';
import { submission } from './release.js';
import { registerReviewRoutes } from './review-routes.js';
import { readPolicyFile } from './rules.js';

const id = 'enterprise-transactions';

function serviceToken(api, { tenantId, origin }) {
  try {
    const service = JSON.parse(
      api.getCredential('TOOL_ONLY__ENTERPRISE_TRANSACTIONS__SERVICE'),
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

async function approve(api, body, context) {
  if (api.pluginConfig.writesEnabled !== true)
    throw new WebhookHttpError(403, 'Draft writes disabled.');
  const preview = reviewPreview(context, body.invoice);
  if (
    Object.keys(body).length !== (Object.hasOwn(body, 'run') ? 3 : 2) ||
    body.approvalDigest !== preview.approvalDigest
  ) {
    queueFailure(context, 'approval_mismatch', preview.invoice, preview.rules);
    throw new WebhookHttpError(
      409,
      'Review the exact invoice and destination before approval.',
    );
  }
  const run = submission(context, preview, body.run, () =>
    // Bounded parsing on the gateway (2026-12-13 implementation limit).
    readPolicyFile('enterprise-shadow-decision.json', 8 * 1024 * 1024),
  );
  if (!run) {
    queueFailure(context, 'release_denied', preview.invoice, preview.rules);
    throw new WebhookHttpError(403, 'Submission lacks valid release evidence.');
  }
  const token = serviceToken(api, preview);
  return executeOnce(
    { ...context, run, approvalDigest: preview.approvalDigest },
    preview,
    () => createDraft(preview, token),
  );
}

export default {
  id,
  kind: 'tool',
  register(api) {
    api.registerTool({
      name: 'enterprise_invoice_preview',
      description:
        'Check arithmetic on non-sensitive quantities and prices only. Keep invoice details in the admin client.',
      parameters: arithmeticSchema,
      handler: previewAmounts,
    });

    registerMonitor(api);
    registerReviewRoutes(api, id, readBody);
    for (const [action, handle] of Object.entries({
      preview: (body, context) => reviewPreview(context, body),
      approve: (body, context) => approve(api, body, context),
    })) {
      api.registerAdminRoute({
        method: 'POST',
        path: `/api/admin/${id}/${action}`,
        rbacAction: 'admin.enterprise-transactions.approve',
        async handler({ req, res, actorSha256 }) {
          res.setHeader('Cache-Control', 'no-store');
          try {
            if (!actorSha256)
              throw new WebhookHttpError(
                403,
                'An authenticated operator is required.',
              );
            const context = evidenceContext(api, actorSha256);
            const body = await readBody(req).catch((error) => {
              queueFailure(context, 'invalid_request');
              throw error;
            });
            const result = await handle(body, context);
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
