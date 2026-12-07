/**
 * Text redactors mask credentials and, optionally, personal data; they do not
 * promise valid serialized JSON. Structured callers use redactSecretsDeep to
 * preserve property names and nesting, unlike the text-only entry points.
 * Private tool replay may preserve nonliteral callback syntax; public text
 * and structured credential values retain strict masking.
 */
import { isCodeCallbackReference } from './code-callback-reference.js';

const REDACTION_DISABLED_ENV = 'HYBRIDCLAW_REDACT_SECRETS';
const HIGH_ENTROPY_MIN_LENGTH = 24;
const HIGH_ENTROPY_THRESHOLD = 3.5;

type RedactionReplacer = (substring: string, ...args: string[]) => string;

export interface SecretRedactionPattern {
  match: RegExp;
  replace: string | RedactionReplacer;
  shouldRun?: (text: string) => boolean;
}

export interface HighEntropyRedactionOptions {
  minLength?: number;
  threshold?: number;
}

export const URL_SECRET_QUERY_PARAM_RE =
  /([?&](?:x-amz-signature|access_token|api[_-]?key|auth|authorization|key|password|refresh_token|secret|signature|token)=)[^&\s"'`]+/gi;

function isRedactionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env[REDACTION_DISABLED_ENV] || '')
    .trim()
    .toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'off';
}

function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '***';
  if (trimmed.length < 18) return '***';
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
}

function shannonEntropy(text: string): number {
  if (!text) return 0;
  const counts = new Map<string, number>();
  for (const char of text) {
    counts.set(char, (counts.get(char) || 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / text.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

export function luhnCheck(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function isAllowlistedEmail(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === 'noreply@github.com';
}

function isPublicIpv4(value: string): boolean {
  const parts = value.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return false;
  }
  const [a, b] = parts;
  if (parts.some((part) => part < 0 || part > 255)) return false;
  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 169 && b === 254) return false;
  if (a === 192 && b === 168) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  return true;
}

function isPublicIpv6(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (!normalized.includes(':')) return false;
  if (normalized === '::1') return false;
  if (
    normalized.startsWith('fe80:') ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd')
  ) {
    return false;
  }
  return true;
}

function isValidSsn(value: string): boolean {
  const match = value.match(/^(\d{3})-(\d{2})-(\d{4})$/);
  if (!match) return false;
  const [, area, group, serial] = match;
  if (area === '000' || area === '666' || area.startsWith('9')) return false;
  if (group === '00' || serial === '0000') return false;
  return true;
}

function replaceEmail(_match: string, value: string): string {
  return isAllowlistedEmail(value) ? value : '***EMAIL_REDACTED***';
}

function replaceIpv4(_match: string, value: string): string {
  return isPublicIpv4(value) ? '***IP_ADDRESS_REDACTED***' : value;
}

function replaceIpv6(_match: string, value: string): string {
  return isPublicIpv6(value) ? '***IP_ADDRESS_REDACTED***' : value;
}

function replaceSsn(_match: string, value: string): string {
  return isValidSsn(value) ? '***SSN_REDACTED***' : value;
}

function isLikelyPhoneNumber(value: string): boolean {
  const trimmed = value.trim();
  if (
    /^\d{4}[-/]\d{2}[-/]\d{2}$/.test(trimmed) ||
    /^\d{2}[-/]\d{2}[-/]\d{2,4}$/.test(trimmed) ||
    /^\d{3}-\d{2}-\d{4}$/.test(trimmed)
  ) {
    return false;
  }

  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return false;
  if (!/[+()/\s.-]/.test(trimmed) && !trimmed.startsWith('0')) return false;
  return true;
}

// A digit run in a URL (host, path, query, fragment) is an id, not a card or
// phone number: a 19-digit TikTok video id passes the Luhn check. The scan
// stops at whitespace, quotes and angle brackets, and looks back at most 2 KiB.
const URL_START_RE = /:\\?\/\\?\/|\bwww\.|\.[a-z]{2,}\\?\//i;
const URL_TOKEN_STOP_RE = /[\s"'`<>]/;

function isInsideUrl(offset: unknown, input: unknown): boolean {
  if (typeof offset !== 'number' || typeof input !== 'string') return false;
  const limit = Math.max(0, offset - 2048);
  let start = offset;
  while (start > limit && !URL_TOKEN_STOP_RE.test(input[start - 1])) start -= 1;
  return URL_START_RE.test(input.slice(start, offset));
}

function replacePhone(
  _match: string,
  value: string,
  offset: unknown,
  input: unknown,
): string {
  return isLikelyPhoneNumber(value) && !isInsideUrl(offset, input)
    ? '***PHONE_REDACTED***'
    : value;
}

function replaceCreditCard(
  _match: string,
  value: string,
  offset: unknown,
  input: unknown,
): string {
  return luhnCheck(value) && !isInsideUrl(offset, input)
    ? '***CREDIT_CARD_REDACTED***'
    : value;
}

function unwrapQuotedValue(value: string): {
  quote: '"' | "'" | '';
  inner: string;
} {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && first === last) {
      return {
        quote: first,
        inner: value.slice(1, -1),
      };
    }
  }

  return { quote: '', inner: value };
}

function redactStructuredSecretValue(value: string): string {
  const { quote, inner } = unwrapQuotedValue(value);
  const redacted = redactSecrets(inner);
  const next = redacted !== inner ? redacted : maskSecret(inner);
  return quote ? `${quote}${next}${quote}` : next;
}

function redactConnectionString(value: string): string {
  const schemeIdx = value.indexOf('://');
  if (schemeIdx === -1) return '***CONNECTION_STRING_REDACTED***';
  return `${value.slice(0, schemeIdx + 3)}***`;
}

function containsDigit(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 48 && code <= 57) return true;
  }
  return false;
}

// Prose ("bearer auth,", "bearer tokens.") and code ("bearer = ...") after
// "Bearer" name no credential, and masking them rewrites replayed tool history.
// A token has a letter or digit and is not a word: up to 15 letters plus
// sentence punctuation, as the longest word seen there is "authentication".
const BEARER_PROSE_WORD_RE = /^[A-Za-z]{1,15}[.:!?)\]]*$/;

function isBearerToken(value: string): boolean {
  return /[A-Za-z0-9]/.test(value) && !BEARER_PROSE_WORD_RE.test(value);
}

function redactEscapedJsonSecretValue(value: string, escapes: string): string {
  const open = `${escapes}"`;
  if (!value.startsWith(open)) return maskSecret(value);
  const closed = value.length > open.length && value.endsWith(open);
  const inner = value.slice(open.length, closed ? -open.length : undefined);
  // Escapes are dropped so a kept prefix or suffix cannot end mid-escape.
  return `${open}${maskSecret(inner.replaceAll('\\', ''))}${closed ? open : ''}`;
}

const SECRET_KEY_NAME_SOURCE =
  'api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|webhook[_-]?secret|auth(?:orization)?|token|secret|password|private[_-]?key';
const JSON_SECRET_KEY_RE = new RegExp(
  String.raw`((?:["'])(?:${SECRET_KEY_NAME_SOURCE})(?:["'])\s*:\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^,\s}\]]+)`,
  'gi',
);
// The same key inside JSON that was itself string-encoded k times: every quote
// is preceded by a run of 2^k - 1 backslashes. A value ends at a quote whose
// run is exactly that long; longer runs are quotes escaped inside the value.
// An unterminated value runs to the end of the text (fail closed, owner call
// 2026-12-04: truncated tool output masks the tail rather than leak it).
const JSON_ESCAPED_SECRET_KEY_RE = new RegExp(
  String.raw`((\\+)"(?:${SECRET_KEY_NAME_SOURCE})\2"\s*:\s*)(\2"(?:[^\\]|(?!\2")\\+"|\\+(?![\\"]))*(?:\2"|$)|[^,\s}\]\\]+)`,
  'gi',
);
const ENV_SECRET_ASSIGNMENT_RE =
  /\b((?:KEY|[A-Za-z_][A-Za-z0-9_]*?(?:API[_-]?KEY|ACCESS[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|CLIENT[_-]?SECRET|WEBHOOK[_-]?SECRET|AUTH(?:ORIZATION)?|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE[_-]?KEY)[A-Za-z0-9_]*))\s*=\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s"'`]+)/gi;
const OBJECT_SECRET_KEY_RE = new RegExp(SECRET_KEY_NAME_SOURCE, 'i');

export const CREDENTIAL_REDACTION_PATTERNS: readonly SecretRedactionPattern[] =
  Object.freeze([
    {
      match:
        /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----[\s\S]*?-----END(?: [A-Z0-9]+)* PRIVATE KEY-----/g,
      replace: '***PRIVATE_KEY_REDACTED***',
      shouldRun: (text) => text.includes('PRIVATE KEY'),
    },
    {
      match: JSON_SECRET_KEY_RE,
      replace: (_match: string, prefix: string, value: string) =>
        `${prefix}${redactStructuredSecretValue(value)}`,
      shouldRun: (text) =>
        text.includes(':') && (text.includes('"') || text.includes("'")),
    },
    {
      match: JSON_ESCAPED_SECRET_KEY_RE,
      replace: (
        _match: string,
        prefix: string,
        escapes: string,
        value: string,
      ) => `${prefix}${redactEscapedJsonSecretValue(value, escapes)}`,
      shouldRun: (text) => text.includes('\\"'),
    },
    {
      match: ENV_SECRET_ASSIGNMENT_RE,
      replace: (_match: string, key: string, value: string) =>
        `${key}=${redactStructuredSecretValue(value)}`,
      shouldRun: (text) => text.includes('='),
    },
    {
      // An `Authorization:` header, or a string that is only `Bearer <value>`
      // (a stored header value), makes any value a credential.
      match: /(\bAuthorization\s*:\s*)?\b(Bearer\s+)([^\s"',;]+)/gi,
      replace: (
        match: string,
        header: string | undefined,
        scheme: string,
        value: string,
        _offset: unknown,
        input: unknown,
      ) =>
        header || input === match || isBearerToken(value)
          ? `${header ?? ''}${scheme}${maskSecret(value)}`
          : match,
      shouldRun: (text) => text.toLowerCase().includes('bearer'),
    },
    {
      match:
        /\b((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|mssql):\/\/[^\s"'`]+)/gi,
      replace: (_match: string, value: string) => redactConnectionString(value),
      shouldRun: (text) => text.includes('://'),
    },
    {
      match: /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('github_pat_'),
    },
    {
      match: /\b(gho_[A-Za-z0-9_]{20,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('gho_'),
    },
    {
      match: /\b(ghs_[A-Za-z0-9_]{20,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('ghs_'),
    },
    {
      match: /\b(ghu_[A-Za-z0-9_]{20,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('ghu_'),
    },
    {
      match: /\b(ghp_[A-Za-z0-9_]{20,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('ghp_'),
    },
    {
      match: /\b(npm_[A-Za-z0-9]{20,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('npm_'),
    },
    {
      match: /\b(sk_(?:live|test)_[A-Za-z0-9]{16,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) =>
        text.includes('sk_live_') || text.includes('sk_test_'),
    },
    {
      match: /\b(sk-[A-Za-z0-9_-]{16,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('sk-'),
    },
    {
      match: /\b(AKIA[0-9A-Z]{16})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('AKIA'),
    },
    {
      match: /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('xox'),
    },
    {
      match: /\b(AIza[0-9A-Za-z_-]{35})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('AIza'),
    },
    {
      match: /\b(hf_[A-Za-z0-9]{20,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('hf_'),
    },
    {
      match: /\b(SG\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
      replace: (_match: string, token: string) => maskSecret(token),
      shouldRun: (text) => text.includes('SG.'),
    },
  ]);

export const SECRET_REDACTION_PATTERNS: readonly SecretRedactionPattern[] =
  Object.freeze([
    ...CREDENTIAL_REDACTION_PATTERNS,
    {
      match: /\b([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/gi,
      replace: replaceEmail,
      shouldRun: (text) => text.includes('@'),
    },
    {
      match:
        /\b((?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d))\b/g,
      replace: replaceIpv4,
    },
    {
      match:
        /\b(([0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|::1)\b/g,
      replace: replaceIpv6,
    },
    {
      match: /\b(\d{3}-\d{2}-\d{4})\b/g,
      replace: replaceSsn,
      shouldRun: (text) => text.includes('-'),
    },
    {
      match:
        /(?<!\w)((?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4})(?!\w)/g,
      replace: replacePhone,
      // Every match has a separator from this class (tab, newline, NBSP too).
      shouldRun: (text) => /[\s.-]/.test(text),
    },
    {
      match: /(?<!\w)(\+\d{1,3}(?:[\s./-]?\d){6,14})(?!\w)/g,
      replace: replacePhone,
      shouldRun: (text) => text.includes('+'),
    },
    {
      match: /(?<!\w)(0\d{1,5}(?:[/\s.-]?\d){5,13})(?!\w)/g,
      replace: replacePhone,
    },
    {
      match: /\b((?:\d[ -]?){13,19})\b/g,
      replace: replaceCreditCard,
      shouldRun: containsDigit,
    },
  ]);

export function redactCredentialSecrets(
  text: string,
  force = false,
  preserveCodeCallbacks = false,
): string {
  if (!text || (!force && !isRedactionEnabled())) return text;

  let next = text;
  for (const pattern of CREDENTIAL_REDACTION_PATTERNS) {
    // Guards run after earlier replacements, so each must remain a necessary
    // match condition that prior patterns do not remove.
    if (pattern.shouldRun && !pattern.shouldRun(next)) continue;
    const replace =
      preserveCodeCallbacks && pattern.match === ENV_SECRET_ASSIGNMENT_RE
        ? (
            match: string,
            key: string,
            value: string,
            offset: unknown,
            input: unknown,
          ) =>
            key === 'key' &&
            typeof offset === 'number' &&
            typeof input === 'string' &&
            isCodeCallbackReference(
              input,
              offset,
              value,
              HIGH_ENTROPY_MIN_LENGTH,
            )
              ? match
              : `${key}=${redactStructuredSecretValue(value)}`
        : pattern.replace;
    next = next.replace(pattern.match, replace as never);
  }
  return next;
}

export function redactSecrets(text: string): string {
  if (!text || !isRedactionEnabled()) return text;

  let next = text;
  for (const pattern of SECRET_REDACTION_PATTERNS) {
    // Guards run after earlier replacements, so each must remain a necessary
    // match condition that prior patterns do not remove.
    if (pattern.shouldRun && !pattern.shouldRun(next)) continue;
    next = next.replace(pattern.match, pattern.replace as never);
  }
  return next;
}

// `redactText` picks the patterns: the default hides contact details too, for
// what leaves the user's view (audit, Sentry, exports); `redactCredentialSecrets`
// keeps them for what the user sees of their own data.
export function redactSecretsDeep<T>(
  value: T,
  redactText: (text: string) => string = redactSecrets,
): T {
  if (!isRedactionEnabled()) return value;
  if (typeof value === 'string') return redactText(value) as T;
  if (Array.isArray(value)) {
    return value.map((entry) => redactSecretsDeep(entry, redactText)) as T;
  }
  if (!value || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, raw]) => {
      const secretKey = key.match(OBJECT_SECRET_KEY_RE)?.[0];
      // Numeric credentials are masked, but counters such as max_tokens are not.
      if (
        secretKey &&
        (typeof raw === 'string' ||
          (typeof raw === 'number' && secretKey === key))
      ) {
        return [key, redactStructuredSecretValue(String(raw))];
      }
      return [key, redactSecretsDeep(raw, redactText)];
    }),
  ) as T;
}

export function redactHighEntropyStrings(
  text: string,
  options: HighEntropyRedactionOptions = {},
): string {
  if (!text || !isRedactionEnabled()) return text;

  const minLength = options.minLength ?? HIGH_ENTROPY_MIN_LENGTH;
  const threshold = options.threshold ?? HIGH_ENTROPY_THRESHOLD;
  return text.replace(/[A-Za-z0-9+/=_-]{24,}/g, (candidate) => {
    if (candidate.length < minLength) return candidate;
    if (
      /[/.:\\]/.test(candidate) ||
      candidate.startsWith('-Users-') ||
      candidate.startsWith('~')
    ) {
      return candidate;
    }
    if (/^[0-9a-f]{24,}$/i.test(candidate)) return candidate;
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        candidate,
      )
    ) {
      return candidate;
    }
    if (!/[A-Za-z]/.test(candidate) || !/[0-9]/.test(candidate)) {
      return candidate;
    }
    if (shannonEntropy(candidate) < threshold) return candidate;
    return '***HIGH_ENTROPY_SECRET_REDACTED***';
  });
}
