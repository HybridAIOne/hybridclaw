/**
 * All adapter operations require a fresh read for a named hosted user.
 * Only ordinary drafts can reach the API write. Protected drafts stay human-only.
 * Tool calls, including from autonomous sessions, can queue failed validations.
 */
import {
  readWebhookJsonBody,
  sendWebhookJson,
  WebhookHttpError,
} from '@hybridaione/hybridclaw/plugin-sdk';
import { queueFailure, reviewPreview } from './exceptions.js';
import { bindDelegation, stageHandoff, verifyHandoff } from './handoff.js';
import { authorizeInvoice, requestInvoice } from './identity.js';
import { InvoiceError, invoiceSchema, validId } from './invoice.js';
import { executeOnce } from './ledger.js';
import { registerReviewRoutes } from './review-routes.js';

const id = 'enterprise-transactions';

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

async function approve(access) {
  return executeOnce(access.config, access.preview, async () => {
    const receipt = await requestInvoice(access, '');
    return receipt.status === 'draft' &&
      validId(receipt.draftId) &&
      !receipt.draftId.includes(access.token)
      ? receipt.draftId
      : null;
  });
}

async function reviewed(api, session, body, handle) {
  if (handle !== verifyHandoff && api.pluginConfig.writesEnabled !== true)
    throw new WebhookHttpError(403, 'Draft writes disabled.');
  const proposed = reviewPreview(api.pluginConfig, body.invoice);
  if (
    Object.keys(body).length !== 2 ||
    typeof body.approvalDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(body.approvalDigest)
  ) {
    queueFailure(
      api.pluginConfig,
      'approval_mismatch',
      proposed.invoice,
      proposed.rules,
    );
    throw new WebhookHttpError(409, 'Expected an invoice and review digest.');
  }
  const access = await authorizeInvoice(
    api,
    session,
    proposed,
    handle === verifyHandoff ? body.approvalDigest : undefined,
  );
  const { preview } = access;
  if (body.approvalDigest !== preview.approvalDigest) {
    queueFailure(
      api.pluginConfig,
      'approval_mismatch',
      preview.invoice,
      preview.rules,
    );
    throw new WebhookHttpError(
      409,
      'Review the exact invoice and delegation before approval.',
    );
  }
  if (preview.delegation.mode !== (handle === approve ? 'draft' : 'human-only'))
    throw new WebhookHttpError(403, 'Wrong review mode.');
  if (handle !== verifyHandoff) bindDelegation(preview);
  return handle({ ...access, config: api.pluginConfig });
}

export default {
  id,
  kind: 'tool',
  register(api) {
    api.registerTool({
      name: 'enterprise_invoice_preview',
      description:
        'Validate draft invoice fields and compute line totals. Preview only. A named operator must review the source separately.',
      parameters: invoiceSchema,
      handler: (raw) => reviewPreview(api.pluginConfig, raw).invoice,
    });

    registerReviewRoutes(api, id, readBody);
    for (const [action, handle] of Object.entries({
      preview: async (session, body) =>
        (
          await authorizeInvoice(
            api,
            session,
            reviewPreview(api.pluginConfig, body),
          )
        ).preview,
      approve: (session, body) => reviewed(api, session, body, approve),
      handoff: (session, body) => reviewed(api, session, body, stageHandoff),
      verify: (session, body) => reviewed(api, session, body, verifyHandoff),
    })) {
      api.registerAdminRoute({
        method: 'POST',
        path: `/api/admin/${id}/${action}`,
        rbacAction: 'admin.enterprise-transactions.approve',
        async handler({ req, res, hostedSession }) {
          res.setHeader('Cache-Control', 'no-store');
          try {
            const body = await readBody(req).catch((error) => {
              queueFailure(api.pluginConfig, 'invalid_request');
              throw error;
            });
            const result = await handle(hostedSession, body);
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
