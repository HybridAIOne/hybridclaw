/**
 * All adapter operations require a fresh read for a named hosted user.
 * Only ordinary drafts can reach the API write. Protected drafts stay human-only.
 * The model only sees arithmetic. Signed proposal evidence never grants access.
 */
import {
  readWebhookJsonBody,
  sendWebhookJson,
  WebhookHttpError,
} from '@hybridaione/hybridclaw/plugin-sdk';
import { evidenceContext } from './evidence.js';
import { queueFailure, reviewPreview } from './exceptions.js';
import { requireWritable } from './guardrails.js';
import { bindDelegation, stageHandoff, verifyHandoff } from './handoff.js';
import {
  authorizeInvoice,
  invoiceOperator,
  requestInvoice,
} from './identity.js';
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

async function voidDraft(api, humanId, body, context) {
  requireWrites(api);
  const target = voidTarget(api.pluginConfig, body);
  const access = await authorizeInvoice(api, humanId, target);
  return executeOnce(
    {
      ...context,
      submissionMode: 'manual',
      run: { mode: 'manual', costMicrosUsd: null },
    },
    access,
    dispatchDraft,
  );
}

async function reviewed(api, humanId, body, handle, context) {
  if (handle !== verifyHandoff) requireWrites(api);
  const proposed = reviewPreview(context, body.invoice);
  if (
    Object.keys(body).length !==
      (handle !== verifyHandoff && Object.hasOwn(body, 'run') ? 3 : 2) ||
    typeof body.approvalDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(body.approvalDigest)
  ) {
    queueFailure(
      context,
      'approval_mismatch',
      proposed.invoice,
      proposed.rules,
    );
    throw new WebhookHttpError(409, 'Expected an invoice and review digest.');
  }
  const access = await authorizeInvoice(
    api,
    humanId,
    proposed,
    handle === verifyHandoff ? body.approvalDigest : undefined,
  );
  const { preview } = access;
  if (body.approvalDigest !== preview.approvalDigest) {
    queueFailure(context, 'approval_mismatch', preview.invoice, preview.rules);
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
  const run = submission(context, preview, body.run, () =>
    // Bounded parsing on the gateway (2026-12-13 implementation limit).
    readPolicyFile('enterprise-shadow-decision.json', 8 * 1024 * 1024),
  );
  if (!run) {
    queueFailure(context, 'release_denied', preview.invoice, preview.rules);
    throw new WebhookHttpError(403, 'Submission lacks valid release evidence.');
  }
  const result = await executeOnce(
    { ...context, run },
    access,
    async (write) => {
      bindDelegation(preview);
      return handle(write);
    },
  );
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
        'Check arithmetic on non-sensitive quantities and prices only. Keep invoice details in the admin client.',
      parameters: arithmeticSchema,
      handler: previewAmounts,
    });

    registerMonitor(api);
    registerReviewRoutes(api, id, readBody);
    for (const [action, handle] of Object.entries({
      preview: async (humanId, body, context) =>
        (await authorizeInvoice(api, humanId, reviewPreview(context, body)))
          .preview,
      approve: (humanId, body, context) =>
        reviewed(api, humanId, body, dispatchDraft, context),
      void: (humanId, body, context) => voidDraft(api, humanId, body, context),
      handoff: (humanId, body, context) =>
        reviewed(api, humanId, body, stageHandoff, context),
      verify: (humanId, body, context) =>
        reviewed(api, humanId, body, verifyHandoff, context),
    })) {
      api.registerAdminRoute({
        method: 'POST',
        path: `/api/admin/${id}/${action}`,
        rbacAction: 'admin.enterprise-transactions.approve',
        async handler({ req, res, hostedSession, actorSha256 }) {
          res.setHeader('Cache-Control', 'no-store');
          try {
            if (!actorSha256)
              throw new WebhookHttpError(
                403,
                'An authenticated operator is required.',
              );
            const humanId = invoiceOperator(hostedSession, api.pluginConfig);
            const context = evidenceContext(api, actorSha256);
            const body = await readBody(req).catch((error) => {
              queueFailure(context, 'invalid_request');
              throw error;
            });
            const result = await handle(humanId, body, context);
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
