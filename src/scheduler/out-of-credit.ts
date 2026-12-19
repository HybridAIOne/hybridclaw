/**
 * Turns that HybridAI refused because the account is out of credit. The chat
 * that sent the message is told so, with the plans that keep it going, in
 * place of the provider's error.
 *
 * Scheduled runs refused this way are not broken routines: they run again once
 * the free allowance resets or a plan brings credit, so they never count toward the
 * auto-pause, and each chat hears about it once instead of once per run.
 *
 * The provider error crosses the container as text, so this reads the two
 * refusals HybridAI sends: the free allowance (with its reset time) and an
 * exhausted credit balance.
 */

import { normalizeBaseUrl } from '@hybridclaw/shared/base-url';
import { errorMessage } from '@hybridclaw/shared/errors';
import { HYBRIDAI_BASE_URL } from '../config/config.js';

const OUT_OF_CREDIT =
  /^Provider API error 429: .*(usage limit reached|allowance is exhausted|exceeded your current quota)/i;
const RESETS_AT = /after (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/;
// Without a reset time, say it again a day later at the earliest.
const REPEAT_MS = 86_400_000;
// HybridAI's account page, where a plan is chosen. The apps open their own
// plans screen for it instead.
const PLANS_PATH = '/app/admin/account';

export interface OutOfCredit {
  resetsAt?: number;
}

export function outOfCredit(error: unknown): OutOfCredit | null {
  const message = errorMessage(error);
  if (!OUT_OF_CREDIT.test(message)) return null;
  const reset = RESETS_AT.exec(message);
  const resetsAt = reset ? Date.parse(`${reset[1]}T${reset[2]}:00Z`) : NaN;
  return Number.isFinite(resetsAt) ? { resetsAt } : {};
}

function plansLink(): string {
  return `[See plans](${normalizeBaseUrl(HYBRIDAI_BASE_URL)}${PLANS_PATH})`;
}

function resetTime(resetsAt: number, timeZone?: string | null): string {
  return new Date(resetsAt).toLocaleString('en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timeZone?.trim() || 'UTC',
    timeZoneName: 'short',
  });
}

/** What a chat hears when its own message was refused. */
export function outOfCreditReply(
  credit: OutOfCredit,
  timeZone?: string | null,
): string {
  if (!credit.resetsAt)
    return `This agent is out of credit. ${plansLink()} to keep going.`;
  return `This agent's free use is used up until ${resetTime(credit.resetsAt, timeZone)}. ${plansLink()} to keep going now.`;
}

// Chat → until when it has been told.
const told = new Map<string, number>();

/**
 * The one message a chat gets while scheduled runs are refused, or null when
 * it already got it for this stretch.
 */
export function outOfCreditNotice(
  chat: string,
  credit: OutOfCredit,
  timeZone?: string | null,
  now = Date.now(),
): string | null {
  if ((told.get(chat) ?? 0) > now) return null;
  told.set(chat, credit.resetsAt ?? now + REPEAT_MS);
  if (!credit.resetsAt)
    return `This agent is out of credit, so your routines are waiting. ${plansLink()} to get them running again.`;
  return `This agent's free use is used up until ${resetTime(credit.resetsAt, timeZone)}, so your routines wait until then. ${plansLink()} to keep them going now.`;
}

export function resetOutOfCreditNotices(): void {
  told.clear();
}
