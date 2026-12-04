/**
 * Confidential placeholder codec: `rehydrate(dehydrate(x), mappings)` is `x`
 * for every text, one placeholder per exact matched spelling, and a
 * placeholder-shaped string in the input never restores a confidential value.
 * NOT the secret redactor (`redact.ts`, one-way) and NOT the runtime wiring
 * (`confidential-runtime.ts` decides which message fields pass through here).
 */
import { escapeRegExp } from '@hybridclaw/shared/regex';
import type {
  ConfidentialRule,
  ConfidentialRuleSet,
  ConfidentialSensitivity,
} from './confidential-rules.js';

const PLACEHOLDER_PREFIX = '«CONF:';
const PLACEHOLDER_SUFFIX = '»';
const PLACEHOLDER_RE = /«CONF:([A-Z0-9_-]+)»/g;
/** Id of tokens that restore their text verbatim and count as no hit. */
const ESCAPE_ID = 'VERBATIM';

const SENSITIVITY_WEIGHTS: Record<ConfidentialSensitivity, number> = {
  low: 3,
  medium: 10,
  high: 30,
  critical: 100,
};

const SCORE_BUCKETS: ReadonlyArray<{
  min: number;
  level: ConfidentialSensitivity;
}> = [
  { min: 100, level: 'critical' },
  { min: 30, level: 'high' },
  { min: 10, level: 'medium' },
  { min: 0, level: 'low' },
];

const MAX_SCORE = 1000;

export interface ConfidentialPlaceholderMap {
  /** placeholder token → the exact text it masked */
  byPlaceholder: Map<string, string>;
  /** rule id → exact matched text → placeholder token */
  byRuleId: Map<string, Map<string, string>>;
  /** placeholder token → confidential class for metadata-only audit counts */
  byPlaceholderClass: Map<string, ConfidentialRule['kind']>;
  /** verbatim token → text it restores (forged placeholders, masked JSON) */
  escapes: Map<string, string>;
  /** placeholder-shaped text seen in input; never minted afterwards */
  reserved: Set<string>;
}

export interface ConfidentialClassCount {
  class: ConfidentialRule['kind'];
  count: number;
}

export interface DehydrateResult {
  text: string;
  mappings: ConfidentialPlaceholderMap;
  hits: number;
  classes: ConfidentialClassCount[];
}

export interface RehydrateResult {
  text: string;
  hits: number;
  classes: ConfidentialClassCount[];
}

export interface ConfidentialFinding {
  ruleId: string;
  kind: ConfidentialRule['kind'];
  label: string;
  sensitivity: ConfidentialSensitivity;
  matches: number;
  /**
   * A short text excerpt around the first match, with the matched span
   * shown verbatim (so a reviewer can decide whether it is a real leak).
   */
  excerpt: string;
  /** The exact substring that matched the rule, in its original casing. */
  match: string;
}

export interface ConfidentialScanResult {
  findings: ConfidentialFinding[];
  totalMatches: number;
  /** raw weighted score (sum of sensitivity weights × matches), capped at {@link MAX_SCORE}. */
  rawScore: number;
  /** 0–100 normalized score for dashboards. */
  score: number;
  severity: ConfidentialSensitivity;
}

export function createPlaceholderMap(): ConfidentialPlaceholderMap {
  return {
    byPlaceholder: new Map(),
    byRuleId: new Map(),
    byPlaceholderClass: new Map(),
    escapes: new Map(),
    reserved: new Set(),
  };
}

function incrementClassCount(
  counts: Map<ConfidentialRule['kind'], number>,
  kind: ConfidentialRule['kind'],
): void {
  counts.set(kind, (counts.get(kind) || 0) + 1);
}

function classCountsToArray(
  counts: Map<ConfidentialRule['kind'], number>,
): ConfidentialClassCount[] {
  return [...counts.entries()]
    .map(([className, count]) => ({ class: className, count }))
    .sort((a, b) => a.class.localeCompare(b.class));
}

function literalRegex(rule: ConfidentialRule): RegExp | null {
  const variants = [rule.literal, ...(rule.literalAliases || [])].filter(
    (entry): entry is string => Boolean(entry),
  );
  if (variants.length === 0) return null;
  variants.sort((a, b) => b.length - a.length);
  const pattern = variants.map(escapeRegExp).join('|');
  const flags = rule.caseInsensitive ? 'giu' : 'gu';
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])(${pattern})(?![\\p{L}\\p{N}_])`,
    flags,
  );
}

function ruleRegex(rule: ConfidentialRule): RegExp | null {
  if (rule.regex) {
    return new RegExp(rule.regex.source, rule.caseInsensitive ? 'gi' : 'g');
  }
  return literalRegex(rule);
}

function isTokenTaken(
  token: string,
  mappings: ConfidentialPlaceholderMap,
): boolean {
  return (
    mappings.byPlaceholder.has(token) ||
    mappings.escapes.has(token) ||
    mappings.reserved.has(token)
  );
}

function mintToken(base: string, mappings: ConfidentialPlaceholderMap): string {
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? base : `${base}-${n}`;
    const token = `${PLACEHOLDER_PREFIX}${id}${PLACEHOLDER_SUFFIX}`;
    if (!isTokenTaken(token, mappings)) return token;
  }
}

/**
 * One placeholder per exact surface form, so rehydration restores the text
 * byte for byte (owner call delegated to this fix, 2026-12-04, fail-closed
 * option: `TCK-1` and `TCK-22` must never collapse into one value). The first
 * form of a rule keeps the bare id (`«CONF:CLIENT_001»`); later forms of the
 * same rule get `-2`, `-3`, … so the model still sees they are one entity.
 */
function placeholderForMatch(
  rule: ConfidentialRule,
  match: string,
  mappings: ConfidentialPlaceholderMap,
): string {
  let forms = mappings.byRuleId.get(rule.id);
  if (!forms) {
    forms = new Map();
    mappings.byRuleId.set(rule.id, forms);
  }
  const existing = forms.get(match);
  if (existing) return existing;
  const token = mintToken(rule.id.toUpperCase(), mappings);
  forms.set(match, token);
  mappings.byPlaceholder.set(token, match);
  mappings.byPlaceholderClass.set(token, rule.kind);
  return token;
}

/** A token that rehydrates to `original` verbatim and is never a hit. */
function escapeToken(
  original: string,
  mappings: ConfidentialPlaceholderMap,
): string {
  for (const [token, text] of mappings.escapes) {
    if (text === original) return token;
  }
  const token = mintToken(ESCAPE_ID, mappings);
  mappings.escapes.set(token, original);
  return token;
}

/** Text with the placeholder spans already written into it. */
interface MaskedText {
  text: string;
  /** Sorted, disjoint `[start, end)` spans of minted placeholders. */
  tokens: Array<[number, number]>;
}

/**
 * Replace every match of `regex` in the text between placeholders already
 * written, so a later rule can never rewrite the inside of a placeholder.
 * Placeholders start and end with non-word characters, so a segment edge is a
 * word boundary exactly as the placeholder next to it was. `replace`
 * returning `undefined` leaves that match as plain text.
 */
function replaceOutsideTokens(
  input: MaskedText,
  regex: RegExp,
  replace: (match: string) => string | undefined,
): MaskedText {
  let out = '';
  const outTokens: Array<[number, number]> = [];
  const replaceIn = (segment: string) => {
    let cursor = 0;
    regex.lastIndex = 0;
    for (let found = regex.exec(segment); found; found = regex.exec(segment)) {
      if (found[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      const token = replace(found[0]);
      if (token === undefined) continue;
      out += segment.slice(cursor, found.index);
      outTokens.push([out.length, out.length + token.length]);
      out += token;
      cursor = found.index + found[0].length;
    }
    out += segment.slice(cursor);
  };
  let cursor = 0;
  for (const [start, end] of input.tokens) {
    replaceIn(input.text.slice(cursor, start));
    outTokens.push([out.length, out.length + end - start]);
    out += input.text.slice(start, end);
    cursor = end;
  }
  replaceIn(input.text.slice(cursor));
  return { text: out, tokens: outTokens };
}

/**
 * Masks every rule match, so `rehydrateConfidential(result.text, mappings)`
 * returns `text` exactly. Placeholder-shaped text already in the input is
 * either reserved (never minted later) or, when it names a placeholder these
 * mappings already restore, swapped for an escape token — so untrusted text
 * cannot make rehydration print a confidential value.
 */
export function dehydrateConfidential(
  text: string,
  ruleSet: ConfidentialRuleSet,
  initialMappings?: ConfidentialPlaceholderMap,
): DehydrateResult {
  const mappings = initialMappings || createPlaceholderMap();
  if (!text || ruleSet.rules.length === 0) {
    return { text: text || '', mappings, hits: 0, classes: [] };
  }

  let hits = 0;
  const classCounts = new Map<ConfidentialRule['kind'], number>();
  let state = replaceOutsideTokens(
    { text, tokens: [] },
    new RegExp(PLACEHOLDER_RE.source, 'g'),
    (found) => {
      if (!mappings.byPlaceholder.has(found) && !mappings.escapes.has(found)) {
        // Left as text (rules may still mask what is inside it), but never
        // minted, so it cannot start restoring a value later in the run.
        mappings.reserved.add(found);
        return undefined;
      }
      return escapeToken(found, mappings);
    },
  );
  const regexes = ruleSet.rules.map((rule) => ruleRegex(rule));
  // Repeat until no rule matches: a placeholder written by one rule can give a
  // neighbouring word the boundary an earlier rule needed.
  for (let passHits = -1; passHits !== 0; ) {
    passHits = 0;
    for (const [index, rule] of ruleSet.rules.entries()) {
      const regex = regexes[index];
      if (!regex) continue;
      state = replaceOutsideTokens(state, regex, (found) => {
        passHits += 1;
        incrementClassCount(classCounts, rule.kind);
        return placeholderForMatch(rule, found, mappings);
      });
    }
    hits += passHits;
  }

  return {
    text: state.text,
    mappings,
    hits,
    classes: classCountsToArray(classCounts),
  };
}

export function rehydrateConfidentialWithStats(
  text: string,
  mappings: ConfidentialPlaceholderMap,
): RehydrateResult {
  if (
    !text ||
    (mappings.byPlaceholder.size === 0 && mappings.escapes.size === 0)
  ) {
    return { text, hits: 0, classes: [] };
  }
  let hits = 0;
  const classCounts = new Map<ConfidentialRule['kind'], number>();
  const next = text.replace(PLACEHOLDER_RE, (match) => {
    const escaped = mappings.escapes.get(match);
    if (escaped !== undefined) return escaped;
    const original = mappings.byPlaceholder.get(match);
    if (original === undefined) return match;
    hits += 1;
    const kind = mappings.byPlaceholderClass.get(match);
    if (kind) incrementClassCount(classCounts, kind);
    return original;
  });
  return { text: next, hits, classes: classCountsToArray(classCounts) };
}

const JSON_ESCAPE_RE = /\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g;
const JSON_SHORT_ESCAPES: Record<string, string> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

export interface DehydrateValueResult {
  value: unknown;
  /** True when any string or key in `value` was rewritten. */
  changed: boolean;
  hits: number;
  classes: ConfidentialClassCount[];
}

/**
 * Dehydrates every string and object key inside a JSON-shaped value, so rules
 * match decoded text rather than its JSON spelling (`CORP\\jdoe`, `ü`).
 */
export function dehydrateConfidentialValue(
  value: unknown,
  ruleSet: ConfidentialRuleSet,
  mappings: ConfidentialPlaceholderMap,
): DehydrateValueResult {
  let hits = 0;
  let changed = false;
  const classCounts = new Map<ConfidentialRule['kind'], number>();
  const dehydrateString = (text: string): string => {
    const result = dehydrateConfidential(text, ruleSet, mappings);
    hits += result.hits;
    for (const entry of result.classes) {
      classCounts.set(
        entry.class,
        (classCounts.get(entry.class) || 0) + entry.count,
      );
    }
    if (result.text !== text) changed = true;
    return result.text;
  };
  const walk = (entry: unknown): unknown => {
    if (typeof entry === 'string') return dehydrateString(entry);
    if (Array.isArray(entry)) return entry.map(walk);
    if (!entry || typeof entry !== 'object') return entry;
    return Object.fromEntries(
      Object.entries(entry).map(([key, child]) => [
        dehydrateString(key),
        walk(child),
      ]),
    );
  };
  const next = walk(value);
  return {
    value: changed ? next : value,
    changed,
    hits,
    classes: classCountsToArray(classCounts),
  };
}

/**
 * Dehydrates a JSON document (tool-call arguments) through its decoded values
 * and re-serializes it only when something changed, so the result always
 * parses. Malformed JSON is masked as plain text, unless an escape sequence in
 * it could spell a match the plain text does not show: then the whole string
 * becomes one verbatim token (owner call delegated to this fix, 2026-12-04,
 * fail-closed: a failed call's arguments are hidden rather than half-masked).
 */
export function dehydrateConfidentialJson(
  text: string,
  ruleSet: ConfidentialRuleSet,
  mappings: ConfidentialPlaceholderMap,
): DehydrateResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (text.includes('\\')) {
      const decoded = text.replace(
        JSON_ESCAPE_RE,
        (_match, hex: string | undefined, short: string | undefined) =>
          hex
            ? String.fromCharCode(Number.parseInt(hex, 16))
            : JSON_SHORT_ESCAPES[short ?? ''],
      );
      const probe = dehydrateConfidential(
        decoded,
        ruleSet,
        createPlaceholderMap(),
      );
      if (probe.hits > 0) {
        return {
          text: escapeToken(text, mappings),
          mappings,
          hits: probe.hits,
          classes: probe.classes,
        };
      }
    }
    return dehydrateConfidential(text, ruleSet, mappings);
  }
  const result = dehydrateConfidentialValue(parsed, ruleSet, mappings);
  return {
    text: result.changed ? JSON.stringify(result.value) : text,
    mappings,
    hits: result.hits,
    classes: result.classes,
  };
}

export function rehydrateConfidential(
  text: string,
  mappings: ConfidentialPlaceholderMap,
): string {
  return rehydrateConfidentialWithStats(text, mappings).text;
}

function buildExcerpt(
  source: string,
  matchIndex: number,
  matchLength: number,
  width = 60,
): string {
  if (matchIndex < 0) return '';
  const start = Math.max(0, matchIndex - width);
  const end = Math.min(source.length, matchIndex + matchLength + width);
  const before = source.slice(start, matchIndex);
  const match = source.slice(matchIndex, matchIndex + matchLength);
  const after = source.slice(matchIndex + matchLength, end);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < source.length ? '...' : '';
  return `${prefix}${before}»${match}«${after}${suffix}`
    .replace(/\s+/g, ' ')
    .trim();
}

export function scanForLeaks(
  text: string,
  ruleSet: ConfidentialRuleSet,
): ConfidentialScanResult {
  const findings: ConfidentialFinding[] = [];
  if (!text || ruleSet.rules.length === 0) {
    return {
      findings,
      totalMatches: 0,
      rawScore: 0,
      score: 0,
      severity: 'low',
    };
  }

  let totalMatches = 0;
  let rawScore = 0;

  for (const rule of ruleSet.rules) {
    const regex = ruleRegex(rule);
    if (!regex) continue;
    let matches = 0;
    let firstIndex = -1;
    let firstLength = 0;
    let firstMatchText = '';
    let result: RegExpExecArray | null = regex.exec(text);
    while (result) {
      matches += 1;
      if (firstIndex === -1) {
        firstIndex = result.index;
        firstLength = result[0].length;
        firstMatchText = result[0];
      }
      if (regex.lastIndex === result.index) regex.lastIndex += 1;
      result = regex.exec(text);
    }
    if (matches === 0) continue;
    totalMatches += matches;
    rawScore += SENSITIVITY_WEIGHTS[rule.sensitivity] * matches;
    findings.push({
      ruleId: rule.id,
      kind: rule.kind,
      label: rule.label,
      sensitivity: rule.sensitivity,
      matches,
      excerpt: buildExcerpt(text, firstIndex, firstLength),
      match: firstMatchText,
    });
  }

  const cappedRaw = Math.min(rawScore, MAX_SCORE);
  const score = Math.round((cappedRaw / MAX_SCORE) * 100);
  const severity =
    SCORE_BUCKETS.find((bucket) => cappedRaw >= bucket.min)?.level || 'low';

  findings.sort((a, b) => {
    const sevDiff =
      SENSITIVITY_WEIGHTS[b.sensitivity] - SENSITIVITY_WEIGHTS[a.sensitivity];
    if (sevDiff !== 0) return sevDiff;
    if (b.matches !== a.matches) return b.matches - a.matches;
    return a.label.localeCompare(b.label);
  });

  return {
    findings,
    totalMatches,
    rawScore: cappedRaw,
    score,
    severity,
  };
}
