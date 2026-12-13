/**
 * All adapter operations require a fresh read for a named hosted user.
 * Only ordinary drafts can reach the API write. Protected drafts stay human-only.
 * Tool calls, including from autonomous sessions, only validate input.
 */
import {
  readWebhookJsonBody,
  sendWebhookJson,
  WebhookHttpError,
} from '@hybridaione/hybridclaw/plugin-sdk';
import { bindDelegation, stageHandoff, verifyHandoff } from './handoff.js';
import { authorizeInvoice, requestInvoice } from './identity.js';
import {
  InvoiceError,
  invoiceSchema,
  previewInvoice,
  validateInvoice,
  validId,
} from './invoice.js';
import { executeOnce } from './ledger.js';

const id = 'enterprise-transactions';

async function approve(access) {
  return executeOnce(access.preview, async () => {
    const receipt = await requestInvoice(access, '');
    return receipt.status === 'draft' &&
      validId(receipt.draftId) &&
      !receipt.draftId.includes(access.token)
      ? receipt.draftId
      : null;
  });
}

async function review(api, session, raw, verificationDigest) {
  const review = previewInvoice(api.pluginConfig, raw);
  return authorizeInvoice(api, session, review, verificationDigest);
}

async function reviewed(api, session, body, handle) {
  if (handle !== verifyHandoff && api.pluginConfig.writesEnabled !== true)
    throw new WebhookHttpError(403, 'Draft writes disabled.');
  if (
    Object.keys(body).length !== 2 ||
    typeof body.approvalDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(body.approvalDigest)
  )
    throw new WebhookHttpError(409, 'Expected an invoice and review digest.');
  const access = await review(
    api,
    session,
    body.invoice,
    handle === verifyHandoff ? body.approvalDigest : undefined,
  );
  const { preview } = access;
  if (body.approvalDigest !== preview.approvalDigest)
    throw new WebhookHttpError(
      409,
      'Review the exact invoice and delegation before approval.',
    );
  if (preview.delegation.mode !== (handle === approve ? 'draft' : 'human-only'))
    throw new WebhookHttpError(403, 'Wrong review mode.');
  if (handle !== verifyHandoff) bindDelegation(preview);
  return handle(access);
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
      handler: validateInvoice,
    });

    for (const [action, handle] of Object.entries({
      preview: async (session, body) =>
        (await review(api, session, body)).preview,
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
