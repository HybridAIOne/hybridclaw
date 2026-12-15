/**
 * Admission uses the ledger connection holding BEGIN IMMEDIATE. No network
 * wait belongs under that lock. An unresolved dispatch consumes capacity
 * until reconciliation, even when its rate and daily windows have elapsed.
 */
import {
  fetchPublicHttps,
  isGatewayReadOnly,
  WebhookHttpError,
} from '@hybridaione/hybridclaw/plugin-sdk';
import { validId } from './invoice.js';

// 2026-12-13 implementation choice: cap read age at 30 s. The service must
// also enforce the version and current freeze atomically on every mutation.
const freshnessMs = 30_000;

export function requireWritable() {
  if (isGatewayReadOnly())
    throw new WebhookHttpError(503, 'Gateway is read-only.');
}

export async function readPeriod(
  { origin, tenantId, invoice: { issueDate } },
  token,
) {
  requireWritable();
  const url = new URL('/v1/write-period', origin);
  url.search = new URLSearchParams({ tenantId, issueDate }).toString();
  try {
    const response = await fetchPublicHttps(url.href, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Cache-Control': 'no-cache, no-store',
      },
      maxBytes: 4096,
      timeoutMs: freshnessMs,
    });
    if (response.status === 200) {
      const period = await response.json();
      if (
        period?.tenantId === tenantId &&
        period.issueDate === issueDate &&
        period.open === true &&
        period.frozen === false &&
        validId(period.version) &&
        !period.version.includes(token)
      )
        return period;
    }
  } catch {
    // An upstream error can contain authorization headers or customer data.
  }
  throw new WebhookHttpError(503, 'Could not verify an open, unfrozen period.');
}

export function requireFreshPeriod({ checkedAt }, now) {
  requireWritable();
  if (
    !Number.isSafeInteger(checkedAt) ||
    checkedAt > now ||
    now - checkedAt > freshnessMs
  )
    throw new WebhookHttpError(503, 'Period status unavailable or stale.');
}

export function checkLimits(
  db,
  { origin, tenantId, invoice: { currency, totalMinor } },
  config,
  now,
) {
  const limits = config.dailyLimits?.[currency];
  const { maxConcurrent, writesPerMinute } = config;
  if (
    ![
      limits?.amountMinor,
      limits?.writes,
      maxConcurrent,
      writesPerMinute,
    ].every((value) => Number.isSafeInteger(value) && value > 0)
  )
    throw new WebhookHttpError(
      403,
      'Positive integer write limits required for this currency and target.',
    );

  const day = new Date(now).setUTCHours(0, 0, 0, 0);
  const daily = db
    .prepare(`
    SELECT count(*) AS writes, coalesce(sum(amount_minor),0) AS amount
    FROM invoice_writes WHERE tenant_id = ? AND currency = ? AND created_at >= ?
  `)
    .get(tenantId, currency, day);
  if (
    daily.writes >= limits.writes ||
    totalMinor > limits.amountMinor - daily.amount
  )
    throw new WebhookHttpError(429, 'Daily write budget exhausted.');

  const target = db
    .prepare(`
    SELECT (SELECT count(*) FROM invoice_writes WHERE origin = ? AND state <> 'confirmed') AS pending,
           (SELECT count(*) FROM invoice_writes WHERE origin = ? AND created_at > ?) AS recent
  `)
    .get(origin, origin, now - 60_000);
  if (target.pending >= maxConcurrent || target.recent >= writesPerMinute)
    throw new WebhookHttpError(
      429,
      'Target concurrency or rate limit reached.',
    );
}
