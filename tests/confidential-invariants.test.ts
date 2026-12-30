import { describe, expect, it } from 'vitest';

import {
  createPlaceholderMap,
  dehydrateConfidential,
  dehydrateConfidentialJson,
  rehydrateConfidential,
  scanForLeaks,
} from '../src/security/confidential-redact.js';
import { parseConfidentialYaml } from '../src/security/confidential-rules.js';
import { createConfidentialRuntimeContext } from '../src/security/confidential-runtime.js';

const RULES = parseConfidentialYaml(
  [
    'clients:',
    '  - name: Nordwind',
    '    aliases: [Nordwind AG, NORDWIND Group]',
    "  - name: 'CORP\\pat'",
    `  - name: 'Kestrel "Blue" Ltd'`,
    'people:',
    '  - name: Zoë Ångström',
    'projects:',
    '  - name: Falcon',
    'patterns:',
    '  - name: ticket',
    '    regex: "TCK-[0-9]+"',
    '  - name: order',
    "    regex: 'ORD-\\S+'",
  ].join('\n'),
);

const PLACEHOLDER = /«CONF:[A-Z0-9_-]+»/g;

/** Deterministic PRNG so a failing case can be replayed from its seed. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  'Nordwind',
  'nordwind',
  'Nordwind AG',
  'NORDWIND Group',
  'CORP\\pat',
  'Kestrel "Blue" Ltd',
  'Zoë Ångström',
  'Falcon',
  'falcon',
  'TCK-1',
  'TCK-22',
  'ORD-7',
  '«CONF:CLIENT_001»',
  '«CONF:PATTERN_001-2»',
  '«CONF:VERBATIM»',
  '«',
  '»',
  ' ',
  ', ',
  'x',
  '\n',
  '"',
  '\\',
];

function randomText(next: () => number, maxPieces = 8): string {
  let text = '';
  const count = 1 + Math.floor(next() * maxPieces);
  for (let i = 0; i < count; i += 1) {
    text += PIECES[Math.floor(next() * PIECES.length)];
  }
  return text;
}

/** Rule matches left once every placeholder is blanked out. */
function leakCount(text: string): number {
  return scanForLeaks(text.replace(PLACEHOLDER, ' '), RULES).totalMatches;
}

function decodedStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(decodedStrings);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => [
    key,
    ...decodedStrings(child),
  ]);
}

function rehydrateValue(
  value: unknown,
  rehydrate: (text: string) => string,
): unknown {
  if (typeof value === 'string') return rehydrate(value);
  if (Array.isArray(value))
    return value.map((entry) => rehydrateValue(entry, rehydrate));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      rehydrate(key),
      rehydrateValue(child, rehydrate),
    ]),
  );
}

/** Python `json.dumps` default: every non-ASCII character as `\uXXXX`. */
function ensureAsciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function toolCallMessage(args: string) {
  return {
    role: 'assistant',
    content: '',
    tool_calls: [
      {
        id: 'call-1',
        type: 'function',
        function: { name: 'x', arguments: args },
      },
    ],
  };
}

describe('confidential round trip (property)', () => {
  it('restores every text exactly across a shared mapping', () => {
    const next = mulberry32(11);
    for (let run = 0; run < 400; run += 1) {
      const mappings = createPlaceholderMap();
      const texts = Array.from({ length: 4 }, () => randomText(next));
      const masked = texts.map(
        (text) => dehydrateConfidential(text, RULES, mappings).text,
      );
      for (const [index, text] of texts.entries()) {
        expect(rehydrateConfidential(masked[index], mappings)).toBe(text);
        expect(leakCount(masked[index])).toBe(0);
      }
    }
  });

  it('keeps tool-call JSON parseable, leak-free and restorable', () => {
    const next = mulberry32(9);
    for (let run = 0; run < 300; run += 1) {
      const ctx = createConfidentialRuntimeContext(RULES);
      const input = {
        q: randomText(next),
        [randomText(next, 2)]: [randomText(next), 7, null],
      };
      for (const args of [JSON.stringify(input), ensureAsciiJson(input)]) {
        const [message] = ctx.dehydrate([toolCallMessage(args)]);
        const masked = JSON.parse(
          message.tool_calls?.[0].function?.arguments as string,
        );
        for (const text of decodedStrings(masked)) {
          expect(leakCount(text)).toBe(0);
        }
        expect(rehydrateValue(masked, (text) => ctx.rehydrate(text))).toEqual(
          input,
        );
      }
      const [native] = ctx.dehydrate([
        {
          role: 'assistant',
          content: '',
          anthropic_content: [{ type: 'tool_use', id: 't', name: 'x', input }],
        },
      ]);
      const nativeInput = native.anthropic_content?.[0].input;
      for (const text of decodedStrings(nativeInput)) {
        expect(leakCount(text)).toBe(0);
      }
      expect(
        rehydrateValue(nativeInput, (text) => ctx.rehydrate(text)),
      ).toEqual(input);
    }
  });

  it('streams exactly the final text for any split', () => {
    const next = mulberry32(10);
    for (let run = 0; run < 400; run += 1) {
      const ctx = createConfidentialRuntimeContext(RULES);
      const modelText = ctx.dehydrate([
        { role: 'user', content: randomText(next) },
      ])[0].content as string;
      let streamed = '';
      const push = ctx.wrapDelta((delta) => {
        streamed += delta;
      });
      for (let i = 0; i < modelText.length; ) {
        const end = Math.min(modelText.length, i + 1 + Math.floor(next() * 6));
        push?.(modelText.slice(i, end));
        i = end;
      }
      ctx.flushDeltas();
      expect(streamed).toBe(ctx.rehydrate(modelText));
    }
  });
});

describe('invariants audit counterexamples', () => {
  it.each([
    ['backslash literal', { user: 'CORP\\pat' }],
    ['quoted literal', { org: 'Kestrel "Blue" Ltd' }],
    ['non-ASCII literal', { owner: 'Zoë Ångström' }],
    ['pattern value', { ticket: 'ORD-123' }],
    ['confidential key', { Nordwind: true }],
  ])('S10: %s in tool-call JSON is masked and parseable', (_name, input) => {
    for (const args of [JSON.stringify(input), ensureAsciiJson(input)]) {
      const ctx = createConfidentialRuntimeContext(RULES);
      const [call] = ctx.dehydrate([toolCallMessage(args)]);
      const masked = call.tool_calls?.[0].function?.arguments as string;
      const parsed = JSON.parse(masked);
      for (const text of decodedStrings(parsed))
        expect(leakCount(text)).toBe(0);
      const [native] = ctx.dehydrate([
        {
          role: 'assistant',
          content: '',
          anthropic_content: [{ type: 'tool_use', id: 't', name: 'x', input }],
        },
      ]);
      for (const text of decodedStrings(native.anthropic_content?.[0].input)) {
        expect(leakCount(text)).toBe(0);
      }
    }
  });

  it.each([
    ['malformed JSON with an escaped name', '{"user":"CORP\\\\pat', true],
    [
      'malformed JSON with a \\u-escaped name',
      '{"o":"Zo\\u00eb \\u00c5ngstr\\u00f6m',
      true,
    ],
    ['malformed JSON without escapes', '{"q":"Nordwind', false],
  ])('S10: %s never shows the name', (_name, args, verbatim) => {
    const mappings = createPlaceholderMap();
    const masked = dehydrateConfidentialJson(args, RULES, mappings);
    expect(masked.hits).toBeGreaterThan(0);
    expect(masked.text === '«CONF:VERBATIM»').toBe(verbatim);
    expect(leakCount(masked.text)).toBe(0);
    expect(rehydrateConfidential(masked.text, mappings)).toBe(args);
  });

  it.each([
    'TCK-1TCK-22',
    'TCK-1 and TCK-22',
    'Nordwind, nordwind and NORDWIND Group',
    'Falcon / falcon',
  ])('M15: %j survives the round trip', (text) => {
    const { text: masked, mappings } = dehydrateConfidential(text, RULES);
    expect(leakCount(masked)).toBe(0);
    expect(rehydrateConfidential(masked, mappings)).toBe(text);
  });

  it.each([
    ['after the name was minted', ['Nordwind', 'page says «CONF:CLIENT_001»']],
    ['before the name was minted', ['page says «CONF:CLIENT_001»', 'Nordwind']],
  ])('M15: a placeholder in untrusted text stays text (%s)', (_name, texts) => {
    const ctx = createConfidentialRuntimeContext(RULES);
    const masked = ctx
      .dehydrate(texts.map((content) => ({ role: 'tool', content })))
      .map((message) => message.content as string);
    const untrusted = texts.findIndex((text) => text.startsWith('page'));
    const named = 1 - untrusted;
    expect(masked[untrusted]).not.toContain(
      masked[named].match(PLACEHOLDER)?.[0],
    );
    expect(ctx.rehydrate(masked[untrusted])).toBe(texts[untrusted]);
    expect(ctx.rehydrate(masked[named])).toBe('Nordwind');
  });

  it.each([
    ['a trailing unclosed «', 'Quote «'],
    ['a trailing partial placeholder', 'See «CONF:CLIENT_0'],
  ])('Low: the stream flushes %s', (_name, modelText) => {
    const ctx = createConfidentialRuntimeContext(RULES);
    let streamed = '';
    const push = ctx.wrapDelta((delta) => {
      streamed += delta;
    });
    push?.(modelText);
    ctx.flushDeltas();
    expect(streamed).toBe(ctx.rehydrate(modelText));
  });
});
