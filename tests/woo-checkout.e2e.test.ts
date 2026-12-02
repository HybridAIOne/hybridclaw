import { chromium } from 'playwright';
import { expect, test } from 'vitest';
import { wooCheckoutScript } from '../container/src/woo-checkout.js';

const fixture = `
<form class="checkout woocommerce-checkout">
  <input name="billing_first_name" value="Pat">
  <input name="billing_last_name" value="Example">
  <input name="billing_address_1" value="12 Sample Street">
  <input name="billing_postcode" value="10115">
  <input name="billing_city" value="Berlin">
  <select name="billing_country"><option value="DE">Germany</option></select>
  <input name="payment_method" type="radio" value="cod" checked>
  <table class="woocommerce-checkout-review-order-table">
    <tbody><tr class="cart_item">
      <td class="product-name">Notebook <strong class="product-quantity">× 2</strong> <small>Ruled</small></td>
      <td class="product-total"><span class="woocommerce-Price-amount">€24.00</span></td>
    </tr></tbody>
    <tfoot>
      <tr class="cart-subtotal"><td><span class="woocommerce-Price-amount">€24.00</span></td></tr>
      <tr><td>
        <input type="hidden" name="shipping_method[0]" id="shipping_method_0" value="flat_rate:1">
        <label for="shipping_method_0">Standard shipping <span class="woocommerce-Price-amount">€4.90</span> <time datetime="2026-12-04">2–4 Dec</time></label>
      </td></tr>
      <tr class="order-total"><td><strong><span class="woocommerce-Price-amount">€28.90</span></strong></td></tr>
    </tfoot>
  </table>
  <button type="submit" id="place_order" name="woocommerce_checkout_place_order">Place order</button>
</form>
<script>
  const checkout = document.querySelector('form');
  checkout.addEventListener('submit', (event) => {
    event.preventDefault();
    checkout.dataset.submissions = Number(checkout.dataset.submissions || 0) + 1;
    checkout.classList.add('processing');
  });
</script>`;

test.skipIf(process.env.HYBRIDCLAW_RUN_BROWSER_PLUGIN_E2E !== '1')('reads the review and submits only the approved cart and delivery selection', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const url = 'https://shop.example/checkout';
    await page.route(url, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }));
    await page.goto(url);
    const target = { label: 'Place order' };
    const review = await page.evaluate(wooCheckoutScript(target));
    expect(review).toMatchObject({
      status: 'ready',
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      review: {
        items: [{ name: 'Notebook Ruled', quantity: 2, amount: '€24.00' }],
        subtotal: '€24.00',
        shippingCost: '€4.90',
        total: '€28.90',
        deliveryMethod: 'Standard shipping',
        deliveryEstimate: '2–4 Dec',
        destination: 'Pat E., 10115 Berlin, DE',
      },
    });
    expect(JSON.stringify(review)).not.toContain('Sample Street');

    await page.locator('.order-total .woocommerce-Price-amount').evaluate((amount) => {
      amount.textContent = '€29.90';
    });
    expect(await page.evaluate(wooCheckoutScript({ replay: true }, review.digest))).toEqual({ status: 'changed' });
    expect(await page.locator('form').getAttribute('data-submissions')).toBeNull();

    const updated = await page.evaluate(wooCheckoutScript(target));
    expect(updated.review.total).toBe('€29.90');
    await page.locator('[name=billing_address_1]').fill('14 Sample Street');
    expect(await page.evaluate(wooCheckoutScript({ replay: true }, updated.digest))).toEqual({ status: 'changed' });
    expect(await page.locator('form').getAttribute('data-submissions')).toBeNull();

    const approved = await page.evaluate(wooCheckoutScript(target));
    expect(await page.evaluate(wooCheckoutScript({ replay: true }, approved.digest))).toEqual({ status: 'submitted' });
    expect(await page.evaluate(wooCheckoutScript({ replay: true }, approved.digest))).toEqual({ status: 'unavailable' });
    expect(await page.locator('form').getAttribute('data-submissions')).toBe('1');
  } finally {
    await browser.close();
  }
});
