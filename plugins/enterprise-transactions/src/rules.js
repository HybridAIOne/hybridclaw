/**
 * Only a pinned, operator-installed table can permit a validated invoice.
 * Evaluation has no expression language, network calls or fallback rows.
 */
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '@hybridaione/hybridclaw/plugin-sdk';
import { invoiceSchema, validDate, validId } from './invoice.js';

export function readPolicyFile(filename, limit) {
  const fd = openSync(
    path.join(DATA_DIR, filename),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) return null;
    const bytes = Buffer.alloc(stat.size + 1);
    if (readSync(fd, bytes) !== stat.size) return null;
    return bytes.subarray(0, stat.size);
  } finally {
    closeSync(fd);
  }
}

function validTable(table, tenantId) {
  if (
    table?.schemaVersion !== 1 ||
    table.tenantId !== tenantId ||
    !validId(table.revision) ||
    !Array.isArray(table.rows) ||
    !table.rows.length ||
    Object.keys(table).length !== 4
  )
    return false;
  const seen = new Set();
  for (const row of table.rows) {
    if (
      !invoiceSchema.properties.currency.enum.includes(row?.currency) ||
      seen.has(row.currency) ||
      Object.keys(row).length !== 3 ||
      !Number.isSafeInteger(row.maxTotalMinor) ||
      row.maxTotalMinor < 1 ||
      !Number.isSafeInteger(row.maxTermDays) ||
      row.maxTermDays < 0
    )
      return false;
    seen.add(row.currency);
  }
  return true;
}

export function termDays({ issueDate, dueDate }) {
  if (!validDate(issueDate) || !validDate(dueDate)) return null;
  return (Date.parse(dueDate) - Date.parse(issueDate)) / 86400000;
}

export function evaluateRules({ tenantId, rulesSha256 }, invoice) {
  let table;
  try {
    const bytes = readPolicyFile('enterprise-invoice-rules.json', 16384);
    if (
      !bytes ||
      createHash('sha256').update(bytes).digest('hex') !== rulesSha256
    ) {
      return { code: 'rules_unavailable' };
    }
    table = JSON.parse(bytes.toString('utf8'));
    // Canonical bytes also reject duplicate keys and rounded numbers.
    if (
      !validTable(table, tenantId) ||
      !bytes.equals(Buffer.from(`${JSON.stringify(table, null, 2)}\n`))
    ) {
      return { code: 'rules_invalid' };
    }
  } catch {
    return { code: 'rules_unavailable' };
  }

  const rules = { revision: table.revision, sha256: rulesSha256 };
  const row = table.rows.find((entry) => entry.currency === invoice.currency);
  if (!row) return { rules, code: 'currency_unlisted' };
  if (invoice.totalMinor > row.maxTotalMinor)
    return { rules, code: 'total_limit' };
  if (termDays(invoice) > row.maxTermDays) return { rules, code: 'term_limit' };
  return { rules };
}
