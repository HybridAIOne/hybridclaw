/**
 * Bash `$'…'` (ANSI-C) quoting: the word bash builds from the quoted text, so
 * `$'\x2eenv'` lexes as `.env` exactly as the program receives it. Decodes
 * every escaped bash 5 knows; `\u`/`\U` decode even where an older bash would
 * not, which only over-reports a path. A NUL ends the quoted text, as in bash.
 * NOT the `"…"` or `'…'` lexer: those stay in bash-commands.ts.
 */

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  E: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '?': '?',
};
const NUMERIC_ESCAPES: Readonly<
  Record<string, { digits: RegExp; radix: number }>
> = {
  x: { digits: /^[0-9a-fA-F]{1,2}/, radix: 16 },
  u: { digits: /^[0-9a-fA-F]{1,4}/, radix: 16 },
  U: { digits: /^[0-9a-fA-F]{1,8}/, radix: 16 },
};

// `start` is the index just past `$'`. `end` is the index of the closing `'`,
// or `input.length` when the quote never closes.
export function readAnsiCQuoted(
  input: string,
  start: number,
): { value: string; end: number } {
  let value = '';
  let truncated = false;
  let index = start;
  const append = (text: string) => {
    if (truncated) return;
    const nul = text.indexOf('\0');
    if (nul >= 0) truncated = true;
    value += nul >= 0 ? text.slice(0, nul) : text;
  };
  while (index < input.length && input[index] !== "'") {
    const char = input[index];
    if (char !== '\\' || index + 1 >= input.length) {
      append(char);
      index += 1;
      continue;
    }
    const escaped = input[index + 1];
    const rest = input.slice(index + 2);
    const octal = /^[0-7]{1,3}/.exec(input.slice(index + 1));
    const numeric = NUMERIC_ESCAPES[escaped];
    const digits = numeric?.digits.exec(rest)?.[0];
    if (escaped in SIMPLE_ESCAPES) {
      append(SIMPLE_ESCAPES[escaped]);
      index += 2;
    } else if (octal) {
      append(String.fromCharCode(Number.parseInt(octal[0], 8) & 0xff));
      index += 1 + octal[0].length;
    } else if (numeric && digits) {
      const code = Number.parseInt(digits, numeric.radix);
      append(code <= 0x10ffff ? String.fromCodePoint(code) : `\\${escaped}`);
      index += 2 + digits.length;
    } else if (escaped === 'c' && index + 2 < input.length) {
      const control = input[index + 2];
      append(
        String.fromCharCode(
          control === '?' ? 0x7f : control.toUpperCase().charCodeAt(0) & 0x1f,
        ),
      );
      index += 3;
    } else {
      append(`\\${escaped}`);
      index += 2;
    }
  }
  return { value, end: index };
}
