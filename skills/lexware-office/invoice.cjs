'use strict';

function present(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

module.exports = function validateInvoice(invoice, die, validateUuid) {
  const { voucherDate, address, totalPrice, taxConditions, lineItems } =
    invoice;
  const day = typeof voucherDate === 'string' && voucherDate.slice(0, 10);
  if (
    !day ||
    !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(voucherDate) ||
    !Number.isFinite(Date.parse(voucherDate)) ||
    !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day
  ) {
    die('A valid invoice voucherDate is required.');
  }
  if (address?.contactId !== undefined) {
    if (!present(address.contactId)) die('Invalid invoice contactId.');
    validateUuid(address.contactId, 'address.contactId');
  } else if (
    !present(address?.name) ||
    !present(address.countryCode) ||
    !/^[A-Z]{2}$/.test(address.countryCode)
  ) {
    die('Invoice address requires a contactId or name and countryCode.');
  }

  const currency = totalPrice?.currency;
  if (
    !present(currency) ||
    !/^[A-Z]{3}$/.test(currency) ||
    !present(taxConditions?.taxType)
  ) {
    die('Invoice currency and tax type are required.');
  }
  if (!Array.isArray(lineItems) || !lineItems.length)
    die('Invoice lineItems are required.');
  let billable = false;
  for (const item of lineItems) {
    if (item?.type === 'text' && present(item.name)) continue;
    const price = item?.unitPrice;
    const amount =
      taxConditions.taxType === 'gross' ? price?.grossAmount : price?.netAmount;
    if (
      !['custom', 'material', 'service'].includes(item?.type) ||
      !present(item.name) ||
      !present(item.unitName) ||
      !Number.isFinite(item.quantity) ||
      item.quantity <= 0 ||
      price?.currency !== currency ||
      !Number.isFinite(amount) ||
      amount < 0 ||
      !Number.isFinite(item.quantity * amount) ||
      !Number.isFinite(price.taxRatePercentage) ||
      price.taxRatePercentage < 0 ||
      price.taxRatePercentage > 100
    ) {
      die('Invalid invoice line, quantity, unit price, currency or tax rate.');
    }
    if (amount > 0) billable = true;
  }
  if (!billable) die('Invoice requires a positive billable line.');
  return invoice;
};
