import type { OrderReview } from '@hybridclaw/contracts/agent-io';

export type WooCheckout =
  | { status: 'unsupported' }
  | { status: 'unavailable' }
  | { status: 'changed' }
  | { status: 'submitted' }
  | {
      status: 'ready';
      url: string;
      label: string;
      digest: string;
      review: OrderReview;
    };

// Kept self-contained so the same reader runs in either browser provider.
async function readCheckout(
  target: {
    selector?: boolean;
    label?: string;
    /** The label is no known wording of the last button, so it may be another. */
    guessed?: boolean;
    replay?: boolean;
  },
  expected?: string,
): Promise<WooCheckout> {
  // Method shorthand keeps transpilers from inserting out-of-scope function
  // naming helpers when this function is serialized into the browser.
  const { text, amount, field, read } = {
    text(value: string | null | undefined) {
      return (value || '').replace(/\s+/g, ' ').trim();
    },
    amount(element: Element | null) {
      const value = text(element?.textContent);
      const currency = value.match(/^(?:€ ?(.+)|(.+?) ?€)$/);
      const digits = currency?.[1] || currency?.[2] || '';
      return /^(?:\d+|\d{1,3}(?:[ ,.]\d{3})+)[.,]\d{2}$/.test(digits) &&
        value.length <= 40
        ? value
        : '';
    },
    field(form: HTMLFormElement, name: string) {
      const element = form.elements.namedItem(name);
      return element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement
        ? text(element.value)
        : '';
    },
    read() {
      const forms = document.querySelectorAll<HTMLFormElement>(
        'form.checkout.woocommerce-checkout',
      );
      if (forms.length === 0) return { status: 'unsupported' } as const;
      if (forms.length !== 1) return { status: 'unavailable' } as const;
      const form = forms[0];
      const table = form.querySelector(
        '.woocommerce-checkout-review-order-table',
      );
      const button = form.querySelector<HTMLButtonElement>(
        'button#place_order[type="submit"][name="woocommerce_checkout_place_order"]',
      );
      const label = text(button?.innerText);
      const clicksButton = target.label?.toLowerCase() === label.toLowerCase();
      if (target.guessed && !clicksButton) {
        return { status: 'unsupported' } as const;
      }
      if (
        !table ||
        !button ||
        button.disabled ||
        !button.getClientRects().length ||
        getComputedStyle(button).visibility !== 'visible' ||
        form.matches('.processing') ||
        form.querySelector('.blockUI.blockOverlay')
      ) {
        return { status: 'unavailable' } as const;
      }
      if (
        !target.replay &&
        !target.selector &&
        !(target.label && clicksButton)
      ) {
        return { status: 'unavailable' } as const;
      }
      const lineAmount = '.woocommerce-Price-amount';
      const total = amount(
        table.querySelector(`.order-total td > strong > ${lineAmount}`),
      );
      const subtotal = amount(
        table.querySelector(`.cart-subtotal td > ${lineAmount}`),
      );
      const rows = Array.from(
        table.querySelectorAll<HTMLTableRowElement>('tbody tr.cart_item'),
      );
      const items = rows.map((row) => {
        const nameCell = row.querySelector<HTMLElement>('.product-name');
        const count = nameCell?.querySelector('.product-quantity');
        const quantity = Number(text(count?.textContent).replace(/^×\s*/, ''));
        const description = nameCell?.cloneNode(true) as
          | HTMLElement
          | undefined;
        description?.querySelector('.product-quantity')?.remove();
        const name = text(description?.textContent);
        return {
          name,
          quantity,
          amount: amount(row.querySelector(`.product-total ${lineAmount}`)),
        };
      });
      const shipping = form.querySelectorAll<HTMLInputElement>(
        'input[name^="shipping_method["]:checked, input[type="hidden"][name^="shipping_method["]',
      );
      const method = shipping.length === 1 ? shipping[0] : undefined;
      const shippingLabel = method?.id
        ? form.querySelector<HTMLLabelElement>(
            `label[for="${CSS.escape(method.id)}"]`,
          )
        : undefined;
      const shippingDescription = shippingLabel?.cloneNode(true) as
        | HTMLLabelElement
        | undefined;
      shippingDescription?.querySelector(lineAmount)?.remove();
      shippingDescription?.querySelector('time[datetime]')?.remove();
      const deliveryMethod = text(shippingDescription?.textContent).replace(
        /:\s*$/,
        '',
      );
      const shippingCost = amount(
        shippingLabel?.querySelector(lineAmount) ?? null,
      );
      const estimate = text(
        shippingLabel?.querySelector('time[datetime]')?.textContent,
      );
      const shipSeparately = form.querySelector<HTMLInputElement>(
        '#ship-to-different-address-checkbox',
      )?.checked;
      const prefix = shipSeparately ? 'shipping_' : 'billing_';
      const address = [
        'first_name',
        'last_name',
        'company',
        'address_1',
        'address_2',
        'postcode',
        'city',
        'state',
        'country',
      ].map((key) => field(form, prefix + key));
      const [firstName, lastName, , street, , postcode, city, , country] =
        address;
      const recipient = lastName
        ? text(`${firstName} ${Array.from(lastName)[0]}.`)
        : firstName;
      const destination = [recipient, text(`${postcode} ${city}`), country]
        .filter(Boolean)
        .join(', ');
      const payment = form.querySelector<HTMLInputElement>(
        'input[name="payment_method"]:checked',
      )?.value;
      if (
        !total ||
        !subtotal ||
        items.length < 1 ||
        items.length > 50 ||
        items.some(
          ({ name, quantity, amount }) =>
            !name ||
            name.length > 250 ||
            !Number.isInteger(quantity) ||
            quantity < 1 ||
            quantity > 9999 ||
            !amount,
        ) ||
        !method?.value ||
        !deliveryMethod ||
        deliveryMethod.length > 200 ||
        !street ||
        !postcode ||
        !city ||
        !country ||
        destination.length > 150 ||
        !payment ||
        !label ||
        label.length > 160 ||
        !globalThis.crypto?.subtle
      ) {
        return { status: 'unavailable' } as const;
      }
      const url = location.origin + location.pathname;
      const review: OrderReview = {
        items,
        subtotal,
        ...(shippingCost ? { shippingCost } : {}),
        total,
        deliveryMethod,
        destination,
        ...(estimate && estimate.length <= 120
          ? { deliveryEstimate: estimate }
          : {}),
      };
      return {
        status: 'ready',
        url,
        label,
        review,
        button,
        // Keep the exact destination and selected options in the browser.
        comparison: JSON.stringify([
          location.href,
          label,
          review,
          address,
          method.value,
          payment,
          text(table.querySelector('tfoot')?.textContent),
        ]),
      } as const;
    },
  };
  const first = read();
  if (first.status !== 'ready') return first;
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(first.comparison),
  );
  const digest = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  // Hashing yields. Read again in the same JS turn that would click.
  const latest = read();
  if (latest.status !== 'ready' || latest.comparison !== first.comparison) {
    return { status: 'changed' };
  }
  if (expected !== undefined) {
    if (digest !== expected) return { status: 'changed' };
    latest.button.click();
    return { status: 'submitted' };
  }
  return {
    status: 'ready',
    url: latest.url,
    label: latest.label,
    digest,
    review: latest.review,
  };
}

export function wooCheckoutScript(
  target: Parameters<typeof readCheckout>[0],
  expected?: string,
): string {
  return (
    '(' +
    readCheckout.toString() +
    ')(' +
    JSON.stringify(target) +
    (expected === undefined ? '' : `,${JSON.stringify(expected)}`) +
    ')'
  );
}
