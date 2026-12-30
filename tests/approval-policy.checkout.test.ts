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
  recordPaymentFields,
  recordPaymentPage,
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
    '🔒 Pay now',
    'Pay EUR 23.99',
    'Order now',
    'Order and pay',
    'Authorize payment',
    'Send payment',
    'Verbindlich bestellen',
    'Bestellen und bezahlen',
    'Bestellung aufgeben',
    'Mit PayPal bezahlen',
    'Kaufen für 9,99 €',
    '49,90 € bezahlen',
    'Jetzt für 49,90 € kaufen',
    'Überweisung ausführen',
    'Confirmer et payer',
    'Comprar ahora',
    'Acquista ora',
    'Nu kopen',
    'Passer la commande',
    'Realizar el pedido',
    'Effettua ordine',
    'Conferma e paga',
    'Bestelling plaatsen',
    'Betaal nu',
    'Payer 23,99 €',
    'Order with an obligation to pay',
    'Agree and pay',
    'Pay US$20',
    'Jetzt vorbestellen',
    'Jetzt zahlen mit PayPal',
    'Jetzt zahlen: 49,90 €',
    'Jetzt zahlen (49,90 €)',
    'Jetzt zahlen und bestellen',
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
    'Zahlen und Fakten',
    'Jetzt Zahlen ansehen',
    'Jetzt sollen alle mehr zahlen',
    'Jetzt Termin buchen',
    'Bezahlen mit dem Handy: So geht es',
    'Order history',
    'Weiter',
    '',
  ])('%s does not buy', (label) => {
    expect(isPurchaseLabel(label)).toBe(false);
  });

  test.each([
    'https://shop.example/checkout/payment',
    'https://shop.example/checkouts/cn/abc',
    'https://shop.example/onestepcheckout/',
    'https://shop.example/order/confirm',
    'https://shop.example/buchung/zahlungsdaten',
    'https://shop.example/kasse',
    'https://wallet.example/checkoutnow?token=abc',
    'https://checkout.psp.example/c/abc',
    'https://shop.example/#/checkout/payment',
    'https://shop.example/index.php?route=checkout/checkout',
    'https://shop.example/fr/commande',
    'https://shop.example/afrekenen/',
    'https://shop.example/checkout_confirmation.php',
  ])('%s is a checkout page', (url) => {
    expect(isCheckoutPage(url)).toBe(true);
  });

  test.each([
    'https://shop.example/products/checkout-mug',
    'https://shop.example/cart',
    'https://shop.example/orders/123',
    'https://code.example/blob/main/src/checkout.ts',
    'https://docs.example/guide#payment',
  ])('%s is not a checkout page', (url) => {
    expect(isCheckoutPage(url)).toBe(false);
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

  // No list knows every word a shop puts on its last button.
  test.each([
    ['button', 'Confirm'],
    ['button', 'Agree'],
    ['button', 'Start free trial'],
    ['button', 'Rechnung bezahlen'],
    ['button', 'Apply voucher and pay'],
    ['button', 'Valider'],
    ['', 'Finish'],
    ['link', 'Rechnung bezahlen'],
    ['link', 'Finaliser'],
  ])('on a checkout page, the %s "%s" asks', (role, name) => {
    onCheckout();
    recordBrowserSnapshotRefs({ e1: { role, name } });
    expect(classifyBrowserCheckout('browser_click', { ref: 'e1' })).toEqual({
      kind: 'purchase',
      host: 'shop.example',
      label: name,
      url: 'https://www.shop.example/checkout/review?session=abc',
    });
    expect(
      classifyBrowserCheckout('browser_click', { text: name }),
    ).toMatchObject({ label: name });
  });

  test.each([
    ['button', '+'],
    ['button', 'Continue'],
    ['button', 'Weiter zur Zahlung'],
    ['button', 'Proceed to checkout'],
    ['button', 'Als Gast bestellen'],
    ['button', 'Apply discount code'],
    ['button', 'Change payment method'],
    ['button', 'Menge ändern'],
    ['button', 'Accept all cookies'],
    ['link', 'Terms and conditions'],
    ['button', 'Continuer'],
    ['button', 'Next step'],
    ['button', 'Show order summary'],
    ['button', 'No thanks'],
    ['link', 'Continue'],
    ['radio', 'Mit PayPal bezahlen'],
    ['checkbox', 'I accept the terms'],
    ['textbox', 'First name'],
  ])('on a checkout page, the %s "%s" does not ask', (role, name) => {
    onCheckout();
    recordBrowserSnapshotRefs({ e1: { role, name } });
    expect(classifyBrowserCheckout('browser_click', { ref: 'e1' })).toBeNull();
    expect(classifyBrowserCheckout('browser_click', { text: name })).toBeNull();
  });

  test('a click by text is judged by every element it may land on', () => {
    onCheckout();
    recordBrowserSnapshotRefs({
      e1: { role: 'heading', name: 'Confirm' },
      e2: { role: 'button', name: 'Confirm' },
      e3: { role: 'button', name: 'Continue and pay' },
      e4: { role: 'button', name: 'Edit address' },
    });
    const click = (args: Record<string, unknown>) =>
      classifyBrowserCheckout('browser_click', args);
    expect(click({ text: 'Confirm' })).toMatchObject({ label: 'Confirm' });
    expect(click({ text: 'continue' })).toMatchObject({
      label: 'Continue and pay',
    });
    expect(click({ text: 'Continue', exact: true })).toBeNull();
    expect(click({ text: 'Edit' })).toBeNull();
  });

  test('what a snapshot has shown does not hide a button it has not', () => {
    onCheckout();
    recordBrowserSnapshotRefs({
      e1: { role: 'heading', name: 'Place order' },
      e2: { role: 'heading', name: 'Shipping address' },
      e3: { role: 'checkbox', name: 'I confirm that I have read the terms' },
      e4: { role: 'link', name: 'Terms and conditions' },
      e5: { role: 'button', name: 'Continue shopping' },
    });
    for (const text of ['Place order', 'Confirm', 'Order']) {
      expect(classifyBrowserCheckout('browser_click', { text })).toMatchObject({
        kind: 'purchase',
        label: text,
      });
    }
    for (const text of ['Shipping address', 'conditions', 'Continue']) {
      expect(classifyBrowserCheckout('browser_click', { text })).toBeNull();
    }
    recordPaymentPage();
    expect(
      classifyBrowserCheckout('browser_click', { text: 'Continue' }),
    ).toMatchObject({ kind: 'purchase', label: 'Continue' });
  });

  test.each([
    'Security code',
    'Insurance card number',
    'Membership card number',
  ])('a page that asks for the "%s" is no checkout', (name) => {
    recordBrowserPage({ url: 'https://login.example/challenge' });
    recordBrowserSnapshotRefs({
      e1: { role: 'textbox', name },
      e2: { role: 'button', name: 'Continue' },
    });
    expect(classifyBrowserCheckout('browser_click', { ref: 'e2' })).toBeNull();
    expect(
      classifyBrowserCheckout('browser_press', { key: 'Enter' }),
    ).toBeNull();
  });

  test('harmless words in a selector do not stop the question', () => {
    onCheckout();
    for (const selector of [
      'form[data-context="edit"] button',
      'form:has-text("Details") button[type="submit"]',
    ]) {
      expect(
        classifyBrowserCheckout('browser_click', { selector }),
      ).toMatchObject({ kind: 'purchase', label: '' });
    }
    expect(
      classifyBrowserCheckout('browser_click', {
        selector: 'button:has-text("Buy now")',
      }),
    ).toMatchObject({ kind: 'purchase', label: 'Buy now' });
  });

  test.each([
    [
      'a field',
      () =>
        recordBrowserSnapshotRefs({
          e1: { role: 'textbox', name: 'Card number' },
          e2: { role: 'button', name: 'Continue' },
        }),
    ],
    [
      'a number field',
      () =>
        recordBrowserSnapshotRefs({
          e1: { role: 'spinbutton', name: 'Credit card number' },
          e2: { role: 'button', name: 'Continue' },
        }),
    ],
    [
      'a frame',
      () => {
        recordPaymentFields([null, 'Secure payment input frame']);
        recordBrowserSnapshotRefs({ e2: { role: 'button', name: 'Continue' } });
      },
    ],
    [
      'unlabelled fields',
      () => {
        recordPaymentPage();
        recordBrowserSnapshotRefs({ e2: { role: 'button', name: 'Continue' } });
      },
    ],
  ])('a page that takes a card in %s counts as a checkout', (_name, show) => {
    recordBrowserPage({ url: 'https://school.example/enrol' });
    show();
    expect(
      classifyBrowserCheckout('browser_click', { ref: 'e2' }),
    ).toMatchObject({ kind: 'purchase', label: 'Continue' });
    for (const text of ['Checkout', 'Proceed to payment']) {
      expect(classifyBrowserCheckout('browser_click', { text })).toMatchObject({
        kind: 'purchase',
      });
    }
    expect(
      classifyBrowserCheckout('browser_press', { key: 'Enter' }),
    ).toMatchObject({ kind: 'purchase' });
    recordBrowserPage({ url: 'https://school.example/courses' });
    recordBrowserSnapshotRefs({ e2: { role: 'button', name: 'Continue' } });
    expect(classifyBrowserCheckout('browser_click', { ref: 'e2' })).toBeNull();
  });

  test('on a checkout page, unnamed clicks and Enter ask first', () => {
    onCheckout();
    expect(
      classifyBrowserCheckout('browser_click', { x: 420, y: 610 }),
    ).toMatchObject({ host: 'shop.example', label: '' });
    expect(
      classifyBrowserCheckout('browser_press', { key: 'Enter' }),
    ).toMatchObject({ host: 'shop.example' });
    for (const key of [' ', 'Shift+Enter', 'Control+Space']) {
      expect(classifyBrowserCheckout('browser_press', { key })).toMatchObject({
        host: 'shop.example',
      });
    }
    for (const key of ['Tab', 'Control+a', '+', 'Control++']) {
      expect(classifyBrowserCheckout('browser_press', { key })).toBeNull();
    }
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
