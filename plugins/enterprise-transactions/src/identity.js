/**
 * The hosted session names one human. Only the pinned adapter can attest
 * the bearer principal and the human's current access to both records.
 * A review digest binds that decision but never replaces a fresh check.
 */
import {
  fetchPublicHttps,
  WebhookHttpError,
} from '@hybridaione/hybridclaw/plugin-sdk';
import { digest, validId } from './invoice.js';

function deny() {
  throw new WebhookHttpError(403, 'Invoice delegation denied.');
}

function serviceToken(api, { tenantId, origin }, servicePrincipalId) {
  try {
    const service = JSON.parse(
      api.getCredential('TOOL_ONLY__ENTERPRISE_TRANSACTIONS__SERVICE'),
    );
    if (
      service?.tenantId === tenantId &&
      service.origin === origin &&
      service.servicePrincipalId === servicePrincipalId &&
      typeof service.token === 'string' &&
      /^[A-Za-z0-9._~+/-]+=*$/.test(service.token)
    )
      return service.token;
  } catch {
    // Parsing errors may include fragments of the secret.
  }
  deny();
}

async function post(
  origin,
  path,
  token,
  body,
  key,
  periodVersion,
  draftVersion,
) {
  try {
    const response = await fetchPublicHttps(
      `${origin}/v1/invoice-drafts${path}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(periodVersion && { 'If-Period-Version': periodVersion }),
          ...(draftVersion && { 'If-Match': '"' + draftVersion + '"' }),
          ...(key && { 'Idempotency-Key': key }),
        },
        body: JSON.stringify(body),
        maxBytes: 4096,
      },
    );
    if (response.status === 200 || (key && response.status === 201))
      return await response.json();
    if (response.status !== 403) throw new Error();
  } catch {
    throw new WebhookHttpError(503, 'Invoice service unavailable.');
  }
  deny();
}

export function requireHuman(session, { tenantId, servicePrincipalId }) {
  const humanId = session?.subject;
  if (
    !validId(humanId) ||
    !validId(servicePrincipalId) ||
    humanId === servicePrincipalId ||
    session.tenantId !== tenantId ||
    session.individual !== true ||
    session.mfa !== true ||
    session.explicitAction !== true
  )
    deny();
  return humanId;
}

export function invoiceOperator(session, config) {
  const humanId = requireHuman(session, config);
  if (!Array.isArray(config.humanIds) || !config.humanIds.includes(humanId))
    deny();
  return humanId;
}

export async function authorizeInvoice(
  api,
  humanId,
  review,
  verificationDigest,
) {
  const { servicePrincipalId } = api.pluginConfig;
  const { tenantId, origin, invoice, original } = review;
  const token = serviceToken(api, review, servicePrincipalId);
  const scope = {
    tenantId,
    humanId,
    ...(original
      ? {
          action: 'invoice.void',
          draftId: original.draftId,
          draftVersion: original.version,
          originalKey: original.idempotencyKey,
        }
      : {
          action: 'invoice.draft',
          sourceDocumentId: invoice.sourceDocumentId,
          customerId: invoice.customerId,
        }),
    changeDigest: review.approvalDigest,
    ...(verificationDigest && { verificationDigest }),
  };
  const grant = await post(origin, '/authorize', token, scope);
  if (
    grant?.allowed !== true ||
    grant.verificationDigest !== verificationDigest ||
    grant.servicePrincipalId !== servicePrincipalId ||
    grant.principalType !== 'service' ||
    grant.serviceRole !== 'invoice-drafter' ||
    grant.humanRole !== 'invoice-operator' ||
    (original &&
      (grant.sourceVersion !== original.version || grant.mode !== 'draft')) ||
    !validId(grant.sourceVersion) ||
    grant.sourceVersion.includes(token) ||
    !['draft', 'human-only'].includes(grant.mode) ||
    !Object.entries(scope).every(([key, value]) => grant[key] === value)
  )
    deny();

  const delegation = {
    servicePrincipalId,
    humanId,
    action: scope.action,
    sourceVersion: grant.sourceVersion,
    mode: grant.mode,
  };
  const approvalDigest = digest([review.approvalDigest, delegation]);
  return { preview: { ...review, delegation, approvalDigest }, token };
}

export async function requestInvoice(
  { preview, token, periodVersion },
  path,
  handoffId,
) {
  const {
    origin,
    tenantId,
    invoice,
    idempotencyKey,
    delegation,
    approvalDigest,
  } = preview;
  const result = await post(
    origin,
    path,
    token,
    {
      tenantId,
      delegation,
      approvalDigest,
      ...(preview.original
        ? { originalKey: preview.original.idempotencyKey }
        : handoffId
          ? { handoffId }
          : { invoice }),
    },
    handoffId ? undefined : idempotencyKey,
    periodVersion,
    preview.original?.version,
  );
  if (
    result?.approvalDigest !== approvalDigest ||
    result.tenantId !== tenantId ||
    !Object.entries(delegation).every(
      ([key, value]) => result.delegation?.[key] === value,
    )
  )
    deny();
  return result;
}
