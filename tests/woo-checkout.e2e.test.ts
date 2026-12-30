import { once } from 'node:events';
import http from 'node:http';
import { chromium } from 'playwright';
import { expect, test } from 'vitest';
import { wooCheckoutScript } from '../container/src/woo-checkout.js';
import { useContainerAgentHarness } from './helpers/container-agent.js';

const runAgent = useContainerAgentHarness();
const checkoutTest = test.skipIf(
  process.env.HYBRIDCLAW_RUN_BROWSER_PLUGIN_E2E !== '1',
);

const checkoutForm = `
<form method="post" action="/orders" class="checkout woocommerce-checkout">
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
</form>`;

const fixture =
  checkoutForm +
  `
<script>
  const checkout = document.querySelector('form');
  checkout.addEventListener('submit', (event) => {
    event.preventDefault();
    checkout.dataset.submissions = Number(checkout.dataset.submissions || 0) + 1;
    checkout.classList.add('processing');
  });
</script>`;

checkoutTest(
  'reads the review and submits only the approved cart and delivery selection',
  async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const url = 'https://shop.example/checkout';
      await page.route(url, (route) =>
        route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: fixture,
        }),
      );
      await page.goto(url);
      expect(
        await page.evaluate(
          wooCheckoutScript({ label: 'Confirm', guessed: true }),
        ),
      ).toEqual({ status: 'unsupported' });
      expect(await page.evaluate(wooCheckoutScript({ guessed: true }))).toEqual(
        { status: 'unsupported' },
      );
      expect(
        await page.evaluate(wooCheckoutScript({ label: 'Buy now' })),
      ).toEqual({ status: 'unavailable' });
      expect(
        await page.evaluate(
          wooCheckoutScript({ label: 'Place order', guessed: true }),
        ),
      ).toMatchObject({ status: 'ready' });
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

      await page
        .locator('.order-total .woocommerce-Price-amount')
        .evaluate((amount) => {
          amount.textContent = '€29.90';
        });
      expect(
        await page.evaluate(wooCheckoutScript({ replay: true }, review.digest)),
      ).toEqual({ status: 'changed' });
      expect(
        await page.locator('form').getAttribute('data-submissions'),
      ).toBeNull();

      const updated = await page.evaluate(wooCheckoutScript(target));
      expect(updated.review.total).toBe('€29.90');
      await page.locator('[name=billing_address_1]').fill('14 Sample Street');
      expect(
        await page.evaluate(
          wooCheckoutScript({ replay: true }, updated.digest),
        ),
      ).toEqual({ status: 'changed' });
      expect(
        await page.locator('form').getAttribute('data-submissions'),
      ).toBeNull();

      const approved = await page.evaluate(wooCheckoutScript(target));
      expect(
        await page.evaluate(
          wooCheckoutScript({ replay: true }, approved.digest),
        ),
      ).toEqual({ status: 'submitted' });
      expect(
        await page.evaluate(
          wooCheckoutScript({ replay: true }, approved.digest),
        ),
      ).toEqual({ status: 'unavailable' });
      expect(await page.locator('form').getAttribute('data-submissions')).toBe(
        '1',
      );
    } finally {
      await browser.close();
    }
  },
);

checkoutTest(
  'the worker shows the cart and submits exactly one order after approval',
  async () => {
    const browser = await chromium.launch();
    const orders: URLSearchParams[] = [];
    const page = await browser.newPage();
    const server = http.createServer(async (req, res) => {
      try {
        let body = '';
        for await (const chunk of req) body += chunk;
        if (req.method === 'POST' && req.url === '/orders') {
          orders.push(new URLSearchParams(body));
          res.end('Order received');
          return;
        }
        if (req.method === 'GET' && req.url === '/cart') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(checkoutForm);
          return;
        }
        if (req.method !== 'POST' || req.url !== '/api/browser/tool') {
          res.writeHead(404).end();
          return;
        }
        const { toolName, args } = JSON.parse(body);
        let result: Record<string, unknown> = {};
        switch (toolName) {
          case 'browser_snapshot':
            result = { snapshot: await page.locator('body').innerText() };
            break;
          case 'browser_evaluate':
            result = { result: await page.evaluate(args.expression) };
            break;
          case 'browser_click':
            await page.locator(args.selector).click();
            break;
          case 'browser_frame':
            break;
          default:
            throw new Error(`Unexpected browser tool: ${toolName}`);
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ success: true, url: page.url(), ...result }));
      } catch (error) {
        res
          .writeHead(500)
          .end(JSON.stringify({ success: false, error: String(error) }));
      }
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing shop port');
      const base = `http://127.0.0.1:${address.port}`;
      await page.goto(`${base}/cart`);
      const calls = [
        { name: 'browser_snapshot', arguments: '{}' },
        { name: 'browser_click', arguments: '{"selector":"#place_order"}' },
      ];
      const run = await runAgent(
        calls.map((fn) => ({
          role: 'assistant',
          content: null,
          tool_calls: [{ id: fn.name, type: 'function', function: fn }],
        })),
        {
          gatewayBaseUrl: base,
          gatewayApiToken: 'test-key',
          browserProvider: 'managed-cloud',
          browserAllowPrivateNetwork: true,
          allowedTools: calls.map((fn) => fn.name),
          approvalMode: 'full',
          messages: [
            { role: 'user', content: 'View the cart and order the notebooks.' },
          ],
        },
      );
      const cart = run.requests
        .flatMap((request) => request.messages)
        .find(
          (message) =>
            message.role === 'tool' &&
            message.tool_call_id === 'browser_snapshot',
        );
      expect(cart?.content).toContain('Notebook');
      expect(cart?.content).toContain('€28.90');
      expect(run.output.pendingApproval).toMatchObject({
        toolName: 'browser_click',
        orderReview: {
          total: '€28.90',
          items: [{ name: 'Notebook Ruled', quantity: 2 }],
        },
      });
      expect(orders).toHaveLength(0);

      const approval = `yes ${run.output.pendingApproval!.approvalId}`;
      const reply = {
        messages: [{ role: 'user' as const, content: approval }],
        approvalUserText: approval,
      };
      const approved = await run.followup({
        ...reply,
        requestId: 'approve-once',
      });
      expect(approved.status).toBe('success');
      expect(approved.pendingApproval).toBeUndefined();
      await expect.poll(() => orders.length).toBe(1);
      expect(orders[0].get('shipping_method[0]')).toBe('flat_rate:1');
      const repeated = await run.followup({
        ...reply,
        requestId: 'repeat-approval',
      });
      expect(
        repeated.toolExecutions?.some((tool) => tool.name === 'browser_click'),
      ).toBeFalsy();
      expect(orders).toHaveLength(1);
    } finally {
      await browser.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
  30_000,
);
