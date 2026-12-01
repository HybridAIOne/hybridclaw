/**
 * HTTP side of website sign-ins (`security/browser-sign-ins.ts`).
 *
 * `/api/browser/sign-in` is the agent's: the container's `browser_sign_in`
 * asks, with the gateway token, which store names hold the sign-in for the
 * page's host. It never returns a value; the container injects each one
 * through `/api/secret/inject` like `browser_secret_type`.
 *
 * `/api/sign-ins` is the user's: a client lists sites, saves one (the Hy app's
 * sign-in sheet), or forgets one. POST to `/api/sign-ins/once` hands over a
 * sign-in for one chat and site, held in memory until used or expired.
 * These owner-facing routes never return credential values.
 *
 * Payment cards work the same way (`security/browser-payment-cards.ts`):
 * `/api/browser/payment-card` is the agent's lookup for `browser_fill_payment`,
 * and `/api/payment-cards` is where the user's card sheet hands a card over.
 * A card is held in memory for minutes, so there is no list or delete.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { makeAuditRunId, recordAuditEvent } from '../audit/audit-events.js';
import { GatewayRequestError } from '../errors/gateway-request-error.js';
import { SIGN_IN_ONCE_PATH } from '../security/admin-rbac.js';
import {
  findOneTimeBrowserSignIn,
  holdOneTimeBrowserSignIn,
} from '../security/browser-one-time-sign-ins.js';
import {
  findBrowserPaymentCard,
  saveBrowserPaymentCard,
} from '../security/browser-payment-cards.js';
import {
  deleteBrowserSignIn,
  findBrowserSignIn,
  listBrowserSignIns,
  normalizeBrowserSignInHost,
  saveBrowserSignIn,
} from '../security/browser-sign-ins.js';
import { asRecord } from '../utils/type-guards.js';
import { readJsonBody, sendJson } from './gateway-http-utils.js';

export const BROWSER_SIGN_IN_LOOKUP_PATH = '/api/browser/sign-in';
export const SIGN_INS_PATH = '/api/sign-ins';
export const BROWSER_PAYMENT_CARD_LOOKUP_PATH = '/api/browser/payment-card';
export const PAYMENT_CARDS_PATH = '/api/payment-cards';

export interface SignInAuditContext {
  actor?: string | null;
  sourceIp?: string | null;
}

function requireHost(raw: unknown): string {
  const host = normalizeBrowserSignInHost(raw);
  if (!host) {
    throw new GatewayRequestError(400, 'Expected the site as a hostname.');
  }
  return host;
}

function recordSignInAudit(params: {
  type:
    | 'browser.sign_in_saved'
    | 'browser.sign_in_provided_once'
    | 'browser.sign_in_removed'
    | 'browser.payment_card_entered';
  host: string;
  audit: SignInAuditContext;
  username?: boolean;
}): void {
  recordAuditEvent({
    sessionId: params.audit.actor || 'sign-ins',
    runId: makeAuditRunId('sign-in'),
    event: {
      type: params.type,
      host: params.host,
      actor: params.audit.actor || null,
      sourceIp: params.audit.sourceIp || null,
      ...(params.username === undefined ? {} : { username: params.username }),
    },
  });
}

export async function handleApiBrowserSignInLookup(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = asRecord(await readJsonBody(req));
  const host = requireHost(body?.host);
  const once = findOneTimeBrowserSignIn(host, body?.sessionId);
  const signIn = once ?? findBrowserSignIn(host);
  res.setHeader('Cache-Control', 'no-store');
  sendJson(
    res,
    200,
    signIn
      ? { saved: true, ...signIn, ...(once ? { once: true } : {}) }
      : { saved: false, host },
  );
}

export async function handleApiSignIns(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  audit: SignInAuditContext,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const method = (req.method || 'GET').toUpperCase();
  if (pathname === SIGN_INS_PATH && method === 'GET') {
    sendJson(res, 200, { signIns: listBrowserSignIns() });
    return;
  }
  if (
    (pathname === SIGN_INS_PATH || pathname === SIGN_IN_ONCE_PATH) &&
    method === 'POST'
  ) {
    const body = asRecord(await readJsonBody(req)) ?? {};
    const host = requireHost(body.host);
    const once = pathname === SIGN_IN_ONCE_PATH;
    const params = { host, username: body.username, password: body.password };
    let signIn: ReturnType<typeof saveBrowserSignIn>;
    try {
      signIn = once
        ? holdOneTimeBrowserSignIn({ ...params, sessionId: body.sessionId })
        : saveBrowserSignIn(params);
    } catch (error) {
      throw new GatewayRequestError(
        400,
        error instanceof Error
          ? error.message
          : 'The sign-in was not accepted.',
      );
    }
    recordSignInAudit({
      type: once ? 'browser.sign_in_provided_once' : 'browser.sign_in_saved',
      host,
      audit,
      username: Boolean(signIn.usernameSecret),
    });
    sendJson(res, 200, { host, username: Boolean(signIn.usernameSecret) });
    return;
  }
  if (pathname.startsWith(`${SIGN_INS_PATH}/`) && method === 'DELETE') {
    let rawHost = '';
    try {
      rawHost = decodeURIComponent(pathname.slice(SIGN_INS_PATH.length + 1));
    } catch {
      // A malformed escape is not a hostname either.
    }
    const host = requireHost(rawHost);
    if (!deleteBrowserSignIn(host)) {
      throw new GatewayRequestError(404, `No sign-in is saved for ${host}.`);
    }
    recordSignInAudit({ type: 'browser.sign_in_removed', host, audit });
    sendJson(res, 200, { host, removed: true });
    return;
  }
  throw new GatewayRequestError(405, 'Method not allowed.');
}

export async function handleApiBrowserPaymentCardLookup(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const host = requireHost(asRecord(await readJsonBody(req))?.host);
  const card = findBrowserPaymentCard(host);
  sendJson(res, 200, card ? { saved: true, ...card } : { saved: false, host });
}

export async function handleApiPaymentCards(
  req: IncomingMessage,
  res: ServerResponse,
  audit: SignInAuditContext,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new GatewayRequestError(405, 'Method not allowed.');
  }
  const body = asRecord(await readJsonBody(req)) ?? {};
  const host = requireHost(body.host);
  let saved: ReturnType<typeof saveBrowserPaymentCard>;
  try {
    saved = saveBrowserPaymentCard({
      host,
      number: body.number,
      expiry: body.expiry,
      cvc: body.cvc,
    });
  } catch (error) {
    throw new GatewayRequestError(
      400,
      error instanceof Error ? error.message : 'The card was not taken.',
    );
  }
  recordSignInAudit({ type: 'browser.payment_card_entered', host, audit });
  sendJson(res, 200, {
    host,
    expiresAt: new Date(saved.expiresAt).toISOString(),
  });
}
