import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { TrustedAgentApprovalRuntime } from '../container/src/approval-policy.js';
import {
  classifyBrowserCheckout,
  isCancellationLabel,
  isCancellationPage,
  isCheckoutPage,
  isPurchaseLabel,
  recordBrowserPage,
  recordBrowserSnapshotRefs,
  resetBrowserPage,
} from '../container/src/browser-checkout.js';
import type { ChatMessage } from '../container/src/types.js';
import { useCleanMocks, useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hybridclaw-checkout-approval-');
useCleanMocks({ unstubAllEnvs: true });
afterEach(() => resetBrowserPage());

function createRuntime(mode: 'auto' | 'full' = 'auto') {
  const dir = makeTempDir();
  const runtime = new TrustedAgentApprovalRuntime(
    path.join(dir, 'policy.yaml'),
    path.join(dir, 'agent-trust.json'),
    path.join(dir, 'all-trust.json'),
    path.join(dir, 'legacy-trust.json'),
    undefined,
    path.join(dir, 'pending.json'),
  );
  runtime.setApprovalMode({ mode });
  return runtime;
}

function evaluate(
  runtime: TrustedAgentApprovalRuntime,
  toolName: string,
  args: Record<string, unknown>,
) {
  return runtime.evaluateToolCall({
    toolName,
    argsJson: JSON.stringify(args),
    latestUserPrompt: 'Order the usual coffee beans',
  });
}

function userMessage(content: string): ChatMessage {
  return { role: 'user', content };
}

function onCheckout(): void {
  recordBrowserPage({
    url: 'https://www.shop.example/checkout/review?session=abc',
    title: 'Review your order',
  });
  recordBrowserSnapshotRefs({
    e4: { role: 'button', name: 'Back to cart' },
    e9: { role: 'button', name: 'Place your order' },
  });
}

describe('purchase labels', () => {
  test.each([
    'Place order',
    'Place your order',
    'Buy now',
    'Buy',
    'Pay €23.99',
    'Pay with PayPal',
    'Confirm and pay',
    'Complete purchase',
    'Submit order',
    'Book now',
    'Zahlungspflichtig bestellen',
    'Kostenpflichtig bestellen',
    'Jetzt kaufen',
    'Bestellung abschließen',
    'Kaufen',
    'Jetzt zahlungspflichtig bestellen',
    'Kostenpflichtig wechseln',
    'Zahlungspflichtig abschließen',
    'Wechsel jetzt verbindlich beauftragen',
  ])('%s buys', (label) => {
    expect(isPurchaseLabel(label)).toBe(true);
  });

  test.each([
    'Proceed to checkout',
    'Checkout',
    'Add to cart',
    'In den Warenkorb',
    'Zur Kasse',
    'Payment methods',
    'Buying guide',
    'Weiter',
    '',
  ])('%s does not buy', (label) => {
    expect(isPurchaseLabel(label)).toBe(false);
  });

  test('recognises checkout pages by their path', () => {
    expect(isCheckoutPage('https://shop.example/checkout/payment')).toBe(true);
    expect(isCheckoutPage('https://shop.example/kasse')).toBe(true);
    expect(isCheckoutPage('https://shop.example/products/checkout-mug')).toBe(
      false,
    );
    expect(isCheckoutPage('https://shop.example/cart')).toBe(false);
  });
});

describe('cancellation labels', () => {
  test.each([
    'jetzt kündigen',
    'Jetzt kündigen',
    'Jetzt verbindlich kündigen',
    'Kündigung absenden',
    'Kündigung jetzt bestätigen',
    'Widerruf bestätigen',
    'Jetzt widerrufen',
    'Endgültig kündigen',
    'Confirm cancellation',
    'Finish cancellation',
    'Yes, cancel',
    'Cancel my subscription now',
  ])('%s cancels', (label) => {
    expect(isCancellationLabel(label)).toBe(true);
    expect(isPurchaseLabel(label)).toBe(false);
  });

  test.each([
    'Verträge hier kündigen',
    'Vertrag kündigen',
    'Cancel',
    'Cancel subscription',
    'Kündigungsfristen',
    'Abbrechen',
    'Weiter',
    '',
  ])('%s does not cancel', (label) => {
    expect(isCancellationLabel(label)).toBe(false);
  });

  test('recognises cancellation pages by their path', () => {
    expect(isCancellationPage('https://isp.example/kuendigung')).toBe(true);
    expect(isCancellationPage('https://isp.example/k%C3%BCndigung/')).toBe(
      true,
    );
    expect(isCancellationPage('https://isp.example/account/cancel')).toBe(true);
    expect(
      isCancellationPage('https://isp.example/hilfe/kuendigungsfristen'),
    ).toBe(false);
  });
});

describe('browser checkout classification', () => {
  test('reads a ref click label from the last snapshot', () => {
    onCheckout();
    expect(classifyBrowserCheckout('browser_click', { ref: '@e9' })).toEqual({
      kind: 'purchase',
      host: 'shop.example',
      label: 'Place your order',
      url: 'https://www.shop.example/checkout/review?session=abc',
    });
    expect(classifyBrowserCheckout('browser_click', { ref: 'e4' })).toBeNull();
  });

  test('a click that names two targets is judged by the one it clicks', () => {
    onCheckout();
    // The click lands on the ref; the text beside it is ignored.
    expect(
      classifyBrowserCheckout('browser_click', { ref: 'e9', text: 'Continue' }),
    ).toMatchObject({ kind: 'purchase', label: 'Place your order' });
    expect(
      classifyBrowserCheckout('browser_click', { ref: 'e4', text: 'Buy now' }),
    ).toBeNull();
    expect(
      classifyBrowserCheckout('browser_click', {
        text: 'Buy now',
        selector: '#back',
      }),
    ).toMatchObject({ kind: 'purchase', label: 'Buy now' });
  });

  test('on a checkout page, unnamed clicks and Enter ask first', () => {
    onCheckout();
    expect(
      classifyBrowserCheckout('browser_click', { x: 420, y: 610 }),
    ).toMatchObject({ host: 'shop.example', label: '' });
    expect(
      classifyBrowserCheckout('browser_press', { key: 'Enter' }),
    ).toMatchObject({ host: 'shop.example' });
    expect(classifyBrowserCheckout('browser_press', { key: 'Tab' })).toBeNull();
  });

  test('on a checkout page, a page script asks first', () => {
    onCheckout();
    expect(
      classifyBrowserCheckout('browser_evaluate', { expression: 'buy()' }),
    ).toMatchObject({ kind: 'purchase', host: 'shop.example' });
    recordBrowserPage({ url: 'https://news.example/today' });
    expect(
      classifyBrowserCheckout('browser_evaluate', { expression: 'read()' }),
    ).toBeNull();
  });

  test('off a checkout page, only a buying label counts', () => {
    recordBrowserPage({ url: 'https://news.example/today', title: 'News' });
    expect(classifyBrowserCheckout('browser_click', { x: 1, y: 2 })).toBeNull();
    expect(
      classifyBrowserCheckout('browser_click', { text: 'Buy now' }),
    ).toMatchObject({ host: 'news.example', label: 'Buy now' });
    expect(
      classifyBrowserCheckout('browser_click', { selector: '#placeOrder' }),
    ).toMatchObject({ host: 'news.example' });
  });

  test('a cancellation button is a cancellation, not a purchase', () => {
    recordBrowserPage({
      url: 'https://www.isp.example/vertraege-kuendigen',
      title: 'Kündigung bestätigen',
    });
    recordBrowserSnapshotRefs({
      e3: { role: 'button', name: 'jetzt kündigen' },
    });
    expect(classifyBrowserCheckout('browser_click', { ref: 'e3' })).toEqual({
      kind: 'cancellation',
      host: 'isp.example',
      label: 'jetzt kündigen',
      url: 'https://www.isp.example/vertraege-kuendigen',
    });
  });

  test('on a cancellation page, unnamed clicks and Enter ask first', () => {
    recordBrowserPage({ url: 'https://streaming.example/account/cancel' });
    expect(
      classifyBrowserCheckout('browser_click', { x: 10, y: 20 }),
    ).toMatchObject({ kind: 'cancellation', label: '' });
    expect(
      classifyBrowserCheckout('browser_press', { key: 'Enter' }),
    ).toMatchObject({ kind: 'cancellation' });
  });

  test('a new page forgets the old refs', () => {
    onCheckout();
    recordBrowserPage({ url: 'https://www.shop.example/thanks' });
    expect(classifyBrowserCheckout('browser_click', { ref: '@e9' })).toBeNull();
  });
});

describe('checkout approvals', () => {
  test('a changed reviewed order needs a new approval and cannot reuse the first one', () => {
    const runtime = createRuntime('full');
    const args = {
      toolName: 'browser_click',
      argsJson: '{"selector":"#place_order"}',
      latestUserPrompt: 'Order a notebook',
    };
    const firstOrder = {
      status: 'ready' as const,
      url: 'https://shop.example/checkout',
      label: 'Place order',
      digest: 'first-cart',
      review: {
        items: [{ name: 'Notebook', quantity: 1, amount: '€12.00' }],
        total: '€12.00',
        deliveryMethod: 'Standard shipping',
        destination: '10115 Berlin, DE',
      },
    };
    runtime.setApprovalMode({ mode: 'learning' });
    const first = runtime.evaluateToolCall({
      ...args,
      checkoutOrder: firstOrder,
    });
    expect(first).toMatchObject({ decision: 'required', pinned: true });
    runtime.setApprovalMode({ mode: 'full' });
    const initialReplay = runtime.handleApprovalResponse([
      userMessage(`yes ${first.requestId}`),
    ])?.approvedToolCall;
    expect(initialReplay?.reviewedOrderFingerprint).toBe(first.fingerprint);

    const changed = { ...firstOrder, digest: 'second-cart' };
    const second = runtime.evaluateToolCall({
      ...args,
      ...initialReplay,
      checkoutOrder: changed,
    });
    expect(second.decision).toBe('required');
    expect(second.requestId).not.toBe(first.requestId);
    expect(
      runtime.evaluateToolCall({ ...args, checkoutOrder: firstOrder }).decision,
    ).toBe('required');

    const newReplay = runtime.handleApprovalResponse([
      userMessage(`yes ${second.requestId}`),
    ])?.approvedToolCall;
    expect(
      runtime.evaluateToolCall({
        ...args,
        ...newReplay,
        checkoutOrder: changed,
      }).decision,
    ).toBe('approved_once');
    expect(
      runtime.evaluateToolCall({ ...args, checkoutOrder: changed }).decision,
    ).toBe('required');
    expect(
      runtime.evaluateToolCall({
        ...args,
        ...newReplay,
        checkoutOrder: { status: 'unavailable' },
      }).decision,
    ).toBe('denied');
  });

  test('a purchase click asks, even in full mode', () => {
    for (const mode of ['auto', 'full'] as const) {
      onCheckout();
      const evaluation = evaluate(createRuntime(mode), 'browser_click', {
        ref: '@e9',
      });
      expect(evaluation, mode).toMatchObject({
        tier: 'red',
        pinned: true,
        decision: 'required',
        actionKey: 'browser_purchase:shop.example',
        intent: 'place an order on shop.example (button "Place your order")',
        requestId: expect.any(String),
      });
    }
  });

  test('approval covers one order only', () => {
    onCheckout();
    const runtime = createRuntime();
    expect(evaluate(runtime, 'browser_click', { ref: '@e9' }).decision).toBe(
      'required',
    );
    expect(
      runtime.handleApprovalResponse([userMessage('yes for session')])
        ?.approvalMode,
    ).toBe('once');
    expect(evaluate(runtime, 'browser_click', { ref: '@e9' }).decision).toBe(
      'approved_once',
    );
    expect(evaluate(runtime, 'browser_click', { ref: '@e9' }).decision).toBe(
      'required',
    );
  });

  test('a cancellation click asks, even in full mode', () => {
    for (const mode of ['auto', 'full'] as const) {
      recordBrowserPage({ url: 'https://www.isp.example/kuendigung' });
      recordBrowserSnapshotRefs({
        e3: { role: 'button', name: 'jetzt kündigen' },
      });
      const evaluation = evaluate(createRuntime(mode), 'browser_click', {
        ref: '@e3',
      });
      expect(evaluation, mode).toMatchObject({
        tier: 'red',
        pinned: true,
        decision: 'required',
        actionKey: 'browser_cancellation:isp.example',
        intent: 'cancel a contract on isp.example (button "jetzt kündigen")',
      });
    }
  });

  test('ordinary browsing stays quiet', () => {
    onCheckout();
    expect(
      evaluate(createRuntime(), 'browser_click', { ref: '@e4' }),
    ).toMatchObject({ tier: 'yellow', decision: 'implicit' });
  });
});
