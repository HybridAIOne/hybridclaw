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
import { requireWritable } from './guardrails.js';
import { bindDelegation, stageHandoff, verifyHandoff } from './handoff.js';
import { authorizeInvoice, requestInvoice } from './identity.js';
import { InvoiceError, invoiceSchema, validId } from './invoice.js';
import { executeOnce } from './ledger.js';
import { registerReviewRoutes } from './review-routes.js';
import { voidTarget } from './void.js';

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

async function dispatchDraft(access) {
  const { original } = access.preview;
  const path = original ? `/${original.draftId}/void` : '';
  const receipt = await requestInvoice(access, path);
  if (
    receipt.status !== (original ? 'void' : 'draft') ||
    !validId(receipt.draftId) ||
    !validId(receipt.version) ||
    receipt.draftId.includes(access.token) ||
    receipt.version.includes(access.token) ||
    (original &&
      (receipt.draftId !== original.draftId ||
        receipt.version === original.version))
  )
    return null;
  return { draftId: receipt.draftId, version: receipt.version };
}

function requireWrites(api) {
  if (api.pluginConfig.writesEnabled !== true)
    throw new WebhookHttpError(403, 'Draft writes disabled.');
  requireWritable();
}

async function voidDraft(api, session, body) {
  requireWrites(api);
  const target = voidTarget(api.pluginConfig, body);
  const access = await authorizeInvoice(api, session, target);
  return executeOnce(api.pluginConfig, access, dispatchDraft);
}

async function reviewed(api, session, body, handle) {
  if (handle !== verifyHandoff) requireWrites(api);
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
  if (
    preview.delegation.mode !==
    (handle === dispatchDraft ? 'draft' : 'human-only')
  )
    throw new WebhookHttpError(403, 'Wrong review mode.');
  if (handle === verifyHandoff) return verifyHandoff(access);
  const result = await executeOnce(api.pluginConfig, access, async (write) => {
    bindDelegation(preview);
    return handle(write);
  });
  if (handle !== stageHandoff || result.state !== 'confirmed') return result;
  return {
    status: 'pending',
    approvalDigest: preview.approvalDigest,
    url: `${preview.origin}/invoice-reviews/${result.draftId}`,
  };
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
      approve: (session, body) => reviewed(api, session, body, dispatchDraft),
      void: (session, body) => voidDraft(api, session, body),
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
