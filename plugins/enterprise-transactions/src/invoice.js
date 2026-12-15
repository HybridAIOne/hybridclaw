/**
 * A business document has one key even if the draft changes. The review
 * digest binds every normalized field and the destination.
 * Only numeric quantities and amounts cross the model preview boundary.
 * Neither value authorizes a write.
 */
import { createHash } from 'node:crypto';

const identifier = {
  type: 'string',
  pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$',
};
const idPattern = new RegExp(identifier.pattern);
const amount = {
  type: 'integer',
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
};
const date = { type: 'string', description: 'YYYY-MM-DD' };

function objectSchema(properties) {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required: Object.keys(properties),
  };
}

const lineSchema = objectSchema({
  description: { type: 'string', minLength: 1, maxLength: 200 },
  quantity: amount,
  unitPriceMinor: amount,
});

export const invoiceSchema = objectSchema({
  sourceDocumentId: {
    ...identifier,
    description: 'Existing immutable source order ID. Never invent one.',
  },
  customerId: identifier,
  currency: { type: 'string', enum: ['EUR', 'USD', 'GBP'] },
  issueDate: date,
  dueDate: date,
  lines: { type: 'array', minItems: 1, maxItems: 100, items: lineSchema },
  totalMinor: amount,
});

export const arithmeticSchema = objectSchema({
  lines: {
    ...invoiceSchema.properties.lines,
    items: objectSchema({ quantity: amount, unitPriceMinor: amount }),
  },
  totalMinor: amount,
});

export function previewAmounts(raw) {
  requireFields(raw, arithmeticSchema);
  return {
    lines: validateLines(
      raw.lines,
      raw.totalMinor,
      arithmeticSchema.properties.lines,
    ),
    totalMinor: raw.totalMinor,
  };
}

export class InvoiceError extends Error {}

function requireFields(value, schema) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== schema.required.length ||
    !schema.required.every((name) => Object.hasOwn(value, name))
  ) {
    throw new InvoiceError(`Expected exactly: ${schema.required.join(', ')}.`);
  }
}

export function validId(value) {
  return typeof value === 'string' && idPattern.test(value);
}

export function validDate(value) {
  return (
    typeof value === 'string' &&
    /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

function positive(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export function validateInvoice(raw) {
  requireFields(raw, invoiceSchema);
  const {
    sourceDocumentId,
    customerId,
    currency,
    issueDate,
    dueDate,
    lines,
    totalMinor,
  } = raw;
  if (!validId(sourceDocumentId) || !validId(customerId))
    throw new InvoiceError('Invalid source document or customer ID.');
  if (!invoiceSchema.properties.currency.enum.includes(currency))
    throw new InvoiceError('Unsupported currency.');
  if (!validDate(issueDate) || !validDate(dueDate) || dueDate < issueDate)
    throw new InvoiceError('Invalid invoice dates.');
  const items = validateLines(
    lines,
    totalMinor,
    invoiceSchema.properties.lines,
  );
  return {
    sourceDocumentId,
    customerId,
    currency,
    issueDate,
    dueDate,
    lines: items,
    totalMinor,
  };
}

function validateLines(lines, totalMinor, limits) {
  if (
    !Array.isArray(lines) ||
    lines.length < limits.minItems ||
    lines.length > limits.maxItems
  )
    throw new InvoiceError('Invalid line count.');
  let sum = 0;
  const items = [];
  for (const line of lines) {
    requireFields(line, limits.items);
    const { description, quantity, unitPriceMinor } = line;
    if (
      limits.items === lineSchema &&
      (typeof description !== 'string' ||
        description.length > lineSchema.properties.description.maxLength ||
        !description ||
        description.trim() !== description ||
        /\p{C}|\p{Zl}|\p{Zp}/u.test(description))
    )
      throw new InvoiceError('Invalid line description.');
    if (!positive(quantity) || !positive(unitPriceMinor))
      throw new InvoiceError(
        'Expected positive integer quantities and minor units.',
      );
    const lineTotalMinor = quantity * unitPriceMinor;
    sum += lineTotalMinor;
    if (!positive(sum))
      throw new InvoiceError('Invoice amount exceeds safe integer range.');
    items.push({
      ...(limits.items === lineSchema && { description }),
      quantity,
      unitPriceMinor,
      lineTotalMinor,
    });
  }
  if (totalMinor !== sum)
    throw new InvoiceError('Invoice total does not match lines.');
  return items;
}

export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function invoiceKey(tenantId, sourceDocumentId) {
  if (!validId(tenantId) || !validId(sourceDocumentId))
    throw new InvoiceError('Invalid document identity.');
  return digest(['invoice-draft', tenantId, sourceDocumentId]);
}

export function checkDestination({ tenantId, origin }) {
  if (
    !validId(tenantId) ||
    typeof origin !== 'string' ||
    !origin.startsWith('https://') ||
    URL.parse(origin)?.origin !== origin
  )
    throw new InvoiceError('Configure a tenant and canonical HTTPS origin.');
}

export function previewInvoice({ tenantId, origin }, raw) {
  checkDestination({ tenantId, origin });
  const invoice = validateInvoice(raw);
  const idempotencyKey = invoiceKey(tenantId, invoice.sourceDocumentId);
  const review = { invoice, tenantId, origin, idempotencyKey };
  return { ...review, approvalDigest: digest(review) };
}
