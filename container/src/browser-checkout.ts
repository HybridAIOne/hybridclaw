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
  /** The page has shown a card or account number field. */
  takesPayment: boolean;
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
  takesPayment: false,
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
    state.takesPayment = false;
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
  recordPaymentFields(
    [...next.values()]
      .filter(({ role }) => role === 'textbox' || role === 'spinbutton')
      .map(({ name }) => name),
  );
}

// What shops and payment providers call the field, or the iframe around it. A
// "security code" alone is a sign-in step.
const PAYMENT_FIELD_RE =
  /(?<!gift |health |insurance |library |loyalty |member(?:ship)? )\bcard[ _-]?(?:data|information|input|number|no\b)|\bcredit card|\bpayment input|\bbank account number|kreditkarte|\bkarten-?nummer|kontonummer|kaartnummer|\bcv[cv]\b|\biban\b|num[eé]ro de (?:la )?carte|n[uú]mero de (?:la )?tarjeta|numero (?:della |di )?carta/i;

export function recordPaymentFields(names: unknown[]): void {
  if (names.some((name) => PAYMENT_FIELD_RE.test(String(name ?? '')))) {
    state.takesPayment = true;
  }
}

/** The card was just typed into this page, whatever its fields are called. */
export function recordPaymentPage(): void {
  state.takesPayment = true;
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
  state.takesPayment = false;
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
    '^(?:pre-?)?order (?:now|(?:and|&) pay|with (?:an )?obligation to pay)',
    '^(?:buy|purchase)(?: now| it now| for)?(?:$|\\s|\\W)',
    '^(?:authori[sz]e|complete|confirm|finish|submit) (?:the |your |my )?(?:purchase|order|payment|booking)',
    '^send (?:the |your |my )?payment(?: now)?$',
    '^(?:accept|agree|confirm) (?:and|&) (?:pay|buy|book|order)',
    '^pay(?: now| securely| with|$|\\s+(?:us)?[$€£]|\\s+(?:eur|usd|gbp|chf)\\b|\\s+\\d)',
    '^(?:pay (?:the |this |my )?(?:bill|invoice)|donate(?: now)?(?: (?:us)?[$€£]?\\d.*)?)$',
    '^(?:book|reserve) now',
    '^(?:subscribe|start (?:my |your )?subscription) (?:and|&|for|now)',
    '^(?:jetzt )?(?:verbindlich|(?:zahlungs|kosten)pflichtig) (?:bestellen|buchen|abonnieren|kaufen|abschließen|beauftragen|beantragen|wechseln)',
    '^(?:wechsel|vertrag|tarif) (?:jetzt )?(?:verbindlich |zahlungspflichtig |kostenpflichtig )?(?:abschließen|beauftragen)$',
    // "Jetzt Zahlen ansehen" and "Jetzt Termin buchen" are links on any site.
    '^jetzt (?:(?:für|mit) .+ |online |sicher |verbindlich )?(?:kaufen|(?:vor)?bestellen|buchen|bezahlen|zahlen(?=$|\\W*\\d| (?:mit|per|und|&) ))(?!\\p{L})',
    '^(?:kaufen|bestellen|bezahlen)$',
    '^(?:kaufen|bestellen|buchen|bezahlen) (?:und (?:be)?zahlen|für [€\\d]|mit (?:karte|klarna|kreditkarte|paypal))',
    '^(?:mit .+|[\\d.,]+ ?(?:€|eur|chf)) (?:kaufen|bezahlen|zahlen)$',
    '^(?:bestellung|kauf|buchung|zahlung|überweisung) (?:jetzt )?(?:abschließen|abschicken|absenden|aufgeben|ausführen|bestätigen|senden)',
    '^(?:acheter|commander|payer)(?: et payer| maintenant)?$',
    '^(?:confirmer|passer|valider) (?:et payer|(?:la |ma |votre )?commande|le paiement)',
    '^(?:comprar|pagar)(?: ahora)?$',
    '^(?:confirmar|realizar) (?:(?:el|la|mi) )?(?:compra|pago|pedido)',
    '^(?:acquista|paga)(?: ora| adesso)?$',
    "^(?:completa|conferma|effettua|invia) (?:e paga|(?:il |l['’])?(?:acquisto|ordine|pagamento))",
    '^(?:nu (?:bestellen|betalen|kopen)|(?:bestel|betaal|koop) nu)$',
    '^(?:bestellen en betalen|bestelling (?:afronden|bevestigen|plaatsen))$',
    '^(?:payer|pagar|paga|betaal) (?:[$€£]|\\d)',
  ].join('|'),
  'iu',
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
// agent cannot name, or Enter, may be the one that buys. `order/confirm`
// counts like `order-confirm`.
const CHECKOUT_SEGMENT_RE =
  /^(?:(?:express|guest|multi|one-?page|one-?step|secure)?-?checkout(?:s|now|web)?(?:[-_](?:\d|payment|review|confirm(?:ation)?|shipping|summary))?|pay(?:ment)?|(?:zur-)?kasse|bezahlen|zahlung(?:sart|sdaten)?|bestellvorgang|caisse|cassa|commande|paiement|pago|finalizar-compra|pagamento|afrekenen|betalen|place-?order|(?:order|payments)-?(?:confirm|payment|review)|confirm-?order|spc)(?:\.(?:aspx?|cfm|cgi|do|html?|jsp|php))?$/i;
// Hosts that only take payments, such as checkout.stripe.com.
const CHECKOUT_HOST_RE = /^(?:buy|checkout|pay|payments?|secure-?pay)\./i;

// A cancellation form, where an unnamed click may be the one that sends it.
const CANCELLATION_SEGMENT_RE =
  /^(?:k(?:ü|ue)ndigung|k(?:ü|ue)ndigen|cancel(?:lation)?|widerruf)(?:[-_](?:formular|bestaetigung|bestätigung|confirm|form))?(?:\.\w{2,5})?$/i;

// "🔒 Pay now" reads as "Pay now"; a bare "+" stays.
function normalizeLabel(label: string): string {
  const text = label.replace(/\s+/g, ' ').trim();
  return text.replace(/^[^\p{L}\p{N}]+/u, '') || text;
}

function matchesLabel(label: string, pattern: RegExp): boolean {
  const normalized = normalizeLabel(label);
  if (!normalized || normalized.length > 80) return false;
  return pattern.test(normalized);
}

export function isPurchaseLabel(label: string): boolean {
  return matchesLabel(label, PURCHASE_LABEL_RE);
}

export function isCancellationLabel(label: string): boolean {
  return matchesLabel(label, CANCELLATION_LABEL_RE);
}

// Single-page shops keep the step behind `#/`, OpenCart in `?route=`.
function pathSegments(url: string): string[] {
  try {
    const { pathname, hash, searchParams } = new URL(url);
    const route = /^#!?\//.test(hash) ? hash.split('?')[0] : '';
    const path = [pathname, route, searchParams.get('route')].join('/');
    return path.split('/').map((segment) => {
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
  const segments = pathSegments(url);
  return (
    CHECKOUT_HOST_RE.test(hostOf(url)) ||
    segments.some(
      (segment, index) =>
        CHECKOUT_SEGMENT_RE.test(segment) ||
        CHECKOUT_SEGMENT_RE.test(`${segment}-${segments[index + 1]}`),
    )
  );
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

// The element the click lands on, or null when nothing names it. The order and
// the coercion match `resolveClickTarget` in browser-tools.ts: a call that
// names two targets must be judged by the one that is clicked.
function clickTarget(args: Record<string, unknown>): BrowserRefLabel | null {
  const ref = String(args.ref || '').trim();
  if (ref) {
    const target = state.refs.get(normalizeRef(ref));
    return target?.name.trim() ? { ...target, name: target.name.trim() } : null;
  }
  const text = String(args.text || '').trim();
  if (text) return textTarget(text, args.exact === true);
  // `text=Place order`, `button:has-text("Buy now")`, …: words in a selector
  // are reason enough to ask, but never a reason not to, since they may belong
  // to another element (`form[data-context="edit"] button`).
  const words = String(args.selector || '')
    .match(/(?:text=|has-text\(|:contains\()\s*["']?([^"')]+)/i)?.[1]
    .trim();
  return words && (isPurchaseLabel(words) || isCancellationLabel(words))
    ? { role: '', name: words }
    : null;
}

// A text click takes an element with exactly these words, else one that holds
// them: "Continue" also presses "Continue and pay". When several fit, the one
// that may buy counts.
function textTarget(text: string, exact: boolean): BrowserRefLabel {
  const words = (value: string) =>
    value.replace(/\s+/g, ' ').trim().toLowerCase();
  const refs = [...state.refs.values()];
  const same = refs.filter(({ name }) => words(name) === words(text));
  const known =
    same.length > 0 || exact
      ? same
      : refs.filter(({ name }) => words(name).includes(words(text)));
  // An element that no snapshot has shown may carry these exact words, also
  // below a heading that has them.
  const unseen = same.every(({ role }) => role === 'heading')
    ? [{ role: '', name: text }]
    : [];
  const all = [...known, ...unseen];
  return (
    all.find((ref) => commits(ref, isPurchaseLabel)) ??
    all.find((ref) => commits(ref, isCancellationLabel)) ??
    known.find(mayBuy) ??
    unseen.find(
      ({ name }) =>
        COMMIT_WORD_RE.test(name) || NEXT_STEP_RE.test(normalizeLabel(name)),
    ) ??
    all[0]
  );
}

function commits(
  { role, name }: BrowserRefLabel,
  isLabel: (label: string) => boolean,
): boolean {
  return !FORM_FIELD_ROLES.has(role) && isLabel(name);
}

// Roles that fill in the form or show text, never send it: "Pay with PayPal"
// on a radio button only picks the method.
const FORM_FIELD_ROLES = new Set([
  'checkbox',
  'combobox',
  'heading',
  'listbox',
  'option',
  'radio',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'textbox',
]);

const COMMIT_WORD_RE =
  /(?<!\p{L})(?:pay|buy|order|purchase|book|subscribe|donate|confirm|submit|place|complete|finish|finali[sz]e|(?:be)?zahlen|kaufen|bestellen|buchen|abonnieren|spenden|bestätigen|abschließen|abschicken|absenden|aufgeben|freigeben|payer|acheter|commander|confirmer|finaliser|valider|pagar|comprar|confirmar|finalizar|realizar|paga|acquista|completa|conferma|betalen|kopen|plaatsen|afronden|bevestigen)(?!\p{L})/iu;

// Buttons that refuse, leave, or open a dialog.
const OPENS_STEP_RE = new RegExp(
  `^(?:${[
    '[+\\-−–×]',
    'cancel|close(?: dialog)?|abbrechen|schließen|annuler|fermer|cancelar|cerrar|annulla|chiudi|annuleren|sluiten',
    'retour|atrás|volver|indietro|terug',
    '(?:sign|log) ?in|anmelden|einloggen',
    '(?:continue|check ?out) as (?:a )?guest|als gast (?:bestellen|fortfahren|kaufen)',
    '(?:continue|go|proceed) to (?:address|billing|delivery|payment method|review|shipping)(?: method)?',
    'weiter zu[mr]? (?:adresse|bestellübersicht|lieferung|übersicht|versand|zahlungsart)',
    'continue shopping|weiter einkaufen|(?:deliver|ship) to this address|an diese adresse (?:liefern|senden)',
    'review (?:your |my )?order|bestellung (?:über)?prüfen|(?:edit|hide|show|view) (?:my |your )?order(?: details| summary)?',
    'accept (?:all )?cookies|(?:accept|allow) all|alle (?:cookies )?akzeptieren|tout accepter|aceptar todo|accetta tutto|alles accepteren',
    '(?:decline|reject)(?: all)?(?: cookies)?|no,? thanks|(?:alle (?:cookies )?)?ablehnen|nein,? danke|tout refuser|rechazar todo|rifiuta tutto|alles weigeren',
    'cart|chat|details|help|hilfe|info|menu|menü|save|search|speichern|suchen?|warenkorb',
  ].join('|')})$`,
  'i',
);
// Buttons that change the cart or the form, as long as no commit word joins
// in: "Save card and pay" is not one.
const EDITS_FORM_RE =
  /^(?:add|apply|back|change|choose|decrease|delete|edit|enter|go back|hide|increase|previous|redeem|remove|return to|select|show|update|use|view|zurück)(?: .+)?$|^(?:.+ )?(?:aktualisieren|ändern|anwenden|anzeigen|ausblenden|auswählen|bearbeiten|einlösen|entfernen|erhöhen|hinzufügen|löschen|speichern|verringern|verwenden)$/i;
// Opens the next step of a checkout, but may charge the card on a page that
// takes one.
const NEXT_STEP_RE =
  /^(?:(?:save (?:and|&) )?(?:continue|next(?: step)?|proceed)|(?:(?:continue|go|proceed) to )?(?:secure )?checkout|(?:continue|go|proceed) to payment|weiter zur zahlung|(?:speichern (?:und|&) )?(?:fortfahren|weiter)|zum nächsten schritt|(?:weiter )?zur kasse|continuer|suivant|continuar|siguiente|continua|avanti|doorgaan|verder|volgende)$/i;

/** Whether this click on a checkout page may be the one that buys. */
function mayBuy({ role, name }: BrowserRefLabel): boolean {
  if (FORM_FIELD_ROLES.has(role)) return false;
  const label = normalizeLabel(name);
  if (NEXT_STEP_RE.test(label)) return state.takesPayment;
  if (OPENS_STEP_RE.test(label)) return false;
  if (role === 'link') return COMMIT_WORD_RE.test(label);
  if (EDITS_FORM_RE.test(label)) {
    return COMMIT_WORD_RE.test(label) || /\b(?:continue|weiter)\b/i.test(label);
  }
  return true;
}

// Ids and classes shops give the final button (`#placeOrder`, `.buy-now`).
const PURCHASE_SELECTOR_RE =
  /(?:place|submit|confirm)[-_]?order|buy[-_]?now|pay[-_]?now|complete[-_]?purchase|checkout[-_]?submit/i;

// Keys that press the focused button, with modifiers too (`Shift+Enter`). A key
// given as " " is trimmed to "".
const PRESS_KEYS = new Set(['', 'enter', 'numpadenter', 'return', 'space']);

/**
 * The checkout or cancellation this browser call would complete, or `null`.
 *
 * A click commits when its label says so. On a checkout page or one that takes
 * a card, every button counts unless it is known to do something else. There
 * and on a cancellation page, a click the agent cannot name (coordinates, a
 * ref from an older snapshot) and Enter count too: the cheap mistake is asking
 * once too often.
 */
export function classifyBrowserCheckout(
  toolName: string,
  args: Record<string, unknown>,
): CheckoutAction | null {
  const tool = toolName.toLowerCase();
  const url = state.url;
  const host = hostOf(url);
  const checkout = state.takesPayment || isCheckoutPage(url);
  const onPage = (): CheckoutAction | null => {
    if (checkout) return { kind: 'purchase', host, label: '', url };
    if (isCancellationPage(url)) {
      return { kind: 'cancellation', host, label: '', url };
    }
    return null;
  };
  if (tool === 'browser_click') {
    const target = clickTarget(args);
    if (target && commits(target, isPurchaseLabel)) {
      return { kind: 'purchase', host, label: target.name, url };
    }
    if (target && commits(target, isCancellationLabel)) {
      return { kind: 'cancellation', host, label: target.name, url };
    }
    if (
      typeof args.selector === 'string' &&
      PURCHASE_SELECTOR_RE.test(args.selector)
    ) {
      return { kind: 'purchase', host, label: target?.name ?? '', url };
    }
    if (!target) return onPage();
    return checkout && mayBuy(target)
      ? { kind: 'purchase', host, label: target.name, url }
      : null;
  }
  if (tool === 'browser_press') {
    const key = String(args.key || '')
      .toLowerCase()
      .replace(/^.+\+(?=.)/, '')
      .trim();
    if (PRESS_KEYS.has(key)) return onPage();
  }
  // A page script can press any button.
  if (tool === 'browser_evaluate') return onPage();
  return null;
}
