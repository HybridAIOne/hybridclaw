// What the agent's browser is looking at, and whether the next browser call
// would buy something. Browser tools record the page here; the approval
// policy reads it, because a click carries only a ref like `@e12` and the
// button's label lives in the last snapshot.

import { readString } from '@hybridclaw/shared/primitive-values';

export interface BrowserRefLabel {
  role: string;
  name: string;
}

export interface BrowserPageState {
  url: string;
  title: string;
  refs: Map<string, BrowserRefLabel>;
  /** Set after a secret was typed; live frames, pictures and page scripts stay off until the URL changes. */
  framesPaused: boolean;
  /** The last frame captured before pausing, for this page and chat only. */
  safeFrame: { sessionId: string; path: string } | null;
  /**
   * What was typed from the secret store in this browser session, kept out of
   * tool results (`hideTypedSecrets`). It outlives the page: a submitted form
   * can come back in a later page or network log.
   */
  typedSecrets: string[];
}

export interface CheckoutAction {
  /** A purchase spends money; a cancellation ends a contract. */
  kind: 'purchase' | 'cancellation';
  host: string;
  /** The button's own words, or '' when the click target has no label. */
  label: string;
  url: string;
}

const state: BrowserPageState = {
  url: '',
  title: '',
  refs: new Map(),
  framesPaused: false,
  safeFrame: null,
  typedSecrets: [],
};

export function currentBrowserPage(): Readonly<BrowserPageState> {
  return state;
}

export function recordBrowserPage(update: {
  url?: unknown;
  title?: unknown;
}): void {
  const url = readString(update.url);
  if (url && url !== state.url) {
    state.url = url;
    // Refs belong to the page they were read from, and a typed secret to the
    // form it was typed into.
    state.refs = new Map();
    state.framesPaused = false;
    state.safeFrame = null;
  }
  if (typeof update.title === 'string') state.title = update.title.trim();
}

export function recordBrowserSnapshotRefs(refs: unknown): void {
  const next = new Map<string, BrowserRefLabel>();
  if (refs && typeof refs === 'object') {
    for (const [key, value] of Object.entries(refs)) {
      if (!value || typeof value !== 'object') continue;
      const entry = value as Record<string, unknown>;
      next.set(normalizeRef(key), {
        role: typeof entry.role === 'string' ? entry.role : '',
        name: typeof entry.name === 'string' ? entry.name : '',
      });
    }
  }
  state.refs = next;
}

export function pauseBrowserFramesUntilNavigation(): void {
  state.framesPaused = true;
}

export function rememberBrowserFrame(sessionId: string, path: string): void {
  if (!state.framesPaused) state.safeFrame = { sessionId, path };
}

/** A secret now sits in a field of this page; see `hideTypedSecrets`. */
export function recordTypedSecret(value: string): void {
  pauseBrowserFramesUntilNavigation();
  if (value.trim() && !state.typedSecrets.includes(value)) {
    state.typedSecrets.push(value);
  }
}

const HIDDEN_SECRET = '[typed secret]';
// Shorter values (a security code, an expiry month) are hidden only where a
// snapshot shows them as a field's value, not in every price on the page.
const MIN_HIDDEN_ANYWHERE_LENGTH = 6;

function typedSecretPattern(value: string): RegExp {
  const compact = value.replace(/[\s/.-]/g, '');
  // A page may show typed digits regrouped: "4242 4242 …", "04 / 28".
  const core = /^\d+$/.test(compact)
    ? [...compact].join(String.raw`[\s/.-]*`)
    : value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  if (compact.length >= MIN_HIDDEN_ANYWHERE_LENGTH) {
    return new RegExp(String.raw`(?<![\w])${core}(?![\w])`, 'g');
  }
  // `textbox "CVC" [ref=e4]: 123` and `StaticText "123"`, also inside JSON.
  return new RegExp(
    String.raw`(?<=\]: |StaticText \\?")${core}(?=$|\\n|\\?"|\n)`,
    'gm',
  );
}

/**
 * Replace what was typed into the page from the secret store wherever a tool
 * result repeats it. A snapshot shows a text field's value, so without this
 * the model would read a card number back after typing it. Passwords show as
 * dots there already.
 */
export function hideTypedSecrets(text: string): string {
  let next = text;
  for (const value of state.typedSecrets) {
    next = next.replace(typedSecretPattern(value), HIDDEN_SECRET);
  }
  return next;
}

export function resetBrowserPage(): void {
  state.url = '';
  state.title = '';
  state.refs = new Map();
  state.framesPaused = false;
  state.safeFrame = null;
  state.typedSecrets = [];
}

function normalizeRef(raw: string): string {
  return raw.trim().replace(/^@/, '').replace(/^ref=/, '');
}

// Words on the last button of a checkout: they commit money. German shops must
// label it "zahlungspflichtig bestellen" or an equally clear phrase
// (§ 312j BGB), so those wordings are listed in full. "Checkout" and "Proceed
// to checkout" only open the checkout and are deliberately absent.
const PURCHASE_LABEL_RE = new RegExp(
  [
    '^place (?:your |my |the )?order',
    '^(?:buy|purchase)(?: now| it now| for)?(?:$|\\s|\\W)',
    '^(?:complete|confirm|finish|submit) (?:the |your |my )?(?:purchase|order|payment|booking)',
    '^confirm (?:and|&) (?:pay|buy|book|order)',
    '^pay(?: now| securely| with|$|\\s+[$€£]|\\s+\\d)',
    '^(?:book|reserve) now',
    '^(?:subscribe|start (?:my |your )?subscription) (?:and|&|for|now)',
    '^(?:jetzt )?(?:zahlungs|kosten)pflichtig (?:bestellen|buchen|abonnieren|kaufen|abschließen|beauftragen|beantragen|wechseln)',
    '^(?:wechsel|vertrag|tarif) (?:jetzt )?(?:verbindlich |zahlungspflichtig |kostenpflichtig )?(?:abschließen|beauftragen)$',
    '^jetzt (?:kaufen|bestellen|buchen|bezahlen|zahlen)',
    '^(?:kaufen|bestellen|bezahlen)$',
    '^(?:bestellung|kauf|buchung|zahlung) (?:abschließen|abschicken|absenden|bestätigen)',
    '^(?:kauf|bestellung) (?:jetzt )?abschließen',
    '^(?:acheter|commander)(?: et payer| maintenant)?$',
  ].join('|'),
  'i',
);

// Words on the button that sends a cancellation or a withdrawal. German sites
// must label it "jetzt kündigen" or an equally clear phrase (§ 312k BGB), and
// the EU withdrawal button "Widerruf bestätigen", required from 19 June 2026. The entry
// button, "Verträge hier kündigen", only opens the form and is absent, as is a
// bare "Cancel", which closes dialogs.
const CANCELLATION_LABEL_RE = new RegExp(
  [
    '^jetzt (?:verbindlich )?(?:kündigen|widerrufen)$',
    '^(?:kündigung|widerruf) (?:jetzt )?(?:verbindlich )?(?:bestätigen|absenden|abschicken|abschließen|einreichen)$',
    '^(?:verbindlich|endgültig) kündigen$',
    '^(?:confirm|finish|complete|submit) (?:the |my |your )?(?:cancellation|withdrawal)$',
    '^yes,? cancel(?: (?:my |the |your )?(?:subscription|membership|plan|contract))?$',
    '^(?:cancel|end) (?:my |the |your )?(?:subscription|membership|plan|contract) now$',
  ].join('|'),
  'i',
);

// A page that is itself a checkout step. There, a click whose target the
// agent cannot name, or Enter, may be the one that buys.
const CHECKOUT_SEGMENT_RE =
  /^(?:checkout(?:[-_](?:payment|review|confirm|summary))?|payment|kasse|bezahlen|zahlung|zahlungsart|place-?order|order-?review|confirm-?order|spc)(?:\.\w{2,5})?$/i;

// A cancellation form, where an unnamed click may be the one that sends it.
const CANCELLATION_SEGMENT_RE =
  /^(?:k(?:ü|ue)ndigung|k(?:ü|ue)ndigen|cancel(?:lation)?|widerruf)(?:[-_](?:formular|bestaetigung|bestätigung|confirm|form))?(?:\.\w{2,5})?$/i;

function matchesLabel(label: string, pattern: RegExp): boolean {
  const normalized = label.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 80) return false;
  return pattern.test(normalized);
}

export function isPurchaseLabel(label: string): boolean {
  return matchesLabel(label, PURCHASE_LABEL_RE);
}

export function isCancellationLabel(label: string): boolean {
  return matchesLabel(label, CANCELLATION_LABEL_RE);
}

function pathSegments(url: string): string[] {
  try {
    return new URL(url).pathname.split('/').map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  } catch {
    return [];
  }
}

export function isCheckoutPage(url: string): boolean {
  return pathSegments(url).some((segment) => CHECKOUT_SEGMENT_RE.test(segment));
}

export function isCancellationPage(url: string): boolean {
  return pathSegments(url).some((segment) =>
    CANCELLATION_SEGMENT_RE.test(segment),
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// The label of the element the click lands on. The order and the coercion
// match `resolveClickTarget` in browser-tools.ts: a call that names two
// targets must be judged by the one that is clicked.
function clickLabel(args: Record<string, unknown>): string | null {
  const ref = String(args.ref || '').trim();
  if (ref) return state.refs.get(normalizeRef(ref))?.name.trim() || null;
  const text = String(args.text || '').trim();
  if (text) return text;
  const selector = String(args.selector || '').trim();
  if (selector) {
    // `text=Place order`, `button:has-text("Buy now")`, …
    const quoted = selector.match(
      /(?:text=|has-text\(|:contains\()\s*["']?([^"')]+)/i,
    );
    if (quoted?.[1]) return quoted[1].trim();
  }
  return null;
}

// Ids and classes shops give the final button (`#placeOrder`, `.buy-now`).
const PURCHASE_SELECTOR_RE =
  /(?:place|submit|confirm)[-_]?order|buy[-_]?now|pay[-_]?now|complete[-_]?purchase|checkout[-_]?submit/i;

const ENTER_KEYS = new Set(['enter', 'return', 'numpadenter']);

/**
 * The checkout or cancellation this browser call would complete, or `null`.
 *
 * A click commits when its label says so. On a checkout or cancellation page,
 * a click the agent cannot name (coordinates, a ref from an older snapshot)
 * and Enter count too: there the cheap mistake is asking once too often.
 */
export function classifyBrowserCheckout(
  toolName: string,
  args: Record<string, unknown>,
): CheckoutAction | null {
  const tool = toolName.toLowerCase();
  const url = state.url;
  const host = hostOf(url);
  const onPage = (): CheckoutAction | null => {
    if (isCheckoutPage(url)) return { kind: 'purchase', host, label: '', url };
    if (isCancellationPage(url)) {
      return { kind: 'cancellation', host, label: '', url };
    }
    return null;
  };
  if (tool === 'browser_click') {
    const label = clickLabel(args);
    if (label && isPurchaseLabel(label)) {
      return { kind: 'purchase', host, label, url };
    }
    if (label && isCancellationLabel(label)) {
      return { kind: 'cancellation', host, label, url };
    }
    if (
      typeof args.selector === 'string' &&
      PURCHASE_SELECTOR_RE.test(args.selector)
    ) {
      return { kind: 'purchase', host, label: label || '', url };
    }
    return label === null ? onPage() : null;
  }
  if (tool === 'browser_press') {
    const key = String(args.key || '')
      .trim()
      .toLowerCase();
    if (ENTER_KEYS.has(key)) return onPage();
  }
  // A page script can press any button.
  if (tool === 'browser_evaluate') return onPage();
  return null;
}
