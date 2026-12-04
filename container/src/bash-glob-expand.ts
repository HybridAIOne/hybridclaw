/**
 * Bash pathname expansion read from the filesystem at approval time: the
 * files bash hands `echo x > approval-trus?.json`, so pinned matching sees
 * `approval-trust.json`. It may report more than bash (names compare
 * case-insensitively, `.` and `..` match `.*`) but never fewer, unless the
 * tree changes between approval and run. Returns null past the visit budget;
 * the caller then treats the glob as reaching pinned files.
 * NOT the static `.env*` / `/etc` reach in bash-pinned-reach.ts, and NOT a
 * policy glob (packages/shared/src/policy-glob.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { escapeRegExp } from '@hybridclaw/shared/regex';

const GLOB_SEGMENT_RE = /[*?[]/;
// 20k entries (invariants audit, 2026-12-04; owner review pending): well above
// a workspace's top levels, small enough for the approval path.
const MAX_VISITED_ENTRIES = 20_000;

// One bash glob segment as a RegExp. A `[` without its `]` is literal, and a
// bracket holding a POSIX class (`[[:alpha:]]`) widens to any character.
function segmentRegExp(segment: string): RegExp {
  let source = '';
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index];
    if (char === '*') {
      source += '.*';
    } else if (char === '?') {
      source += '.';
    } else if (char === '[') {
      let close = index + 1;
      if (segment[close] === '!' || segment[close] === '^') close += 1;
      if (segment[close] === ']') close += 1;
      // `[:alpha:]`, `[=a=]`, and `[.a.]` hold a `]` of their own.
      while (close < segment.length && segment[close] !== ']') {
        const inner = /^\[([:=.])/.exec(segment.slice(close))?.[1];
        const end = inner ? segment.indexOf(`${inner}]`, close + 2) : -1;
        close = end < 0 ? close + 1 : end + 2;
      }
      if (close >= segment.length) {
        source += '\\[';
        continue;
      }
      const body = segment.slice(index + 1, close);
      const negated = body.startsWith('!') || body.startsWith('^');
      const members = (negated ? body.slice(1) : body).replace(
        /[\\\]^[]/g,
        '\\$&',
      );
      source += /\[[:=.]/.test(body)
        ? '.'
        : `[${negated ? '^' : ''}${members}]`;
      index = close;
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`^${source}$`, 'isu');
}

// `pattern` is absolute or relative to `root`; results keep that form.
export function expandShellGlob(
  pattern: string,
  root: string,
): string[] | null {
  if (!GLOB_SEGMENT_RE.test(pattern)) return [pattern];
  const absolute = path.posix.isAbsolute(pattern);
  const segments = pattern.split('/');
  let matches = [absolute ? '/' : ''];
  let visited = 0;
  for (const segment of absolute ? segments.slice(1) : segments) {
    if (!segment) continue;
    if (!GLOB_SEGMENT_RE.test(segment)) {
      matches = matches.map((match) => path.posix.join(match, segment));
      continue;
    }
    let regexp: RegExp;
    try {
      regexp = segmentRegExp(segment);
    } catch {
      return null;
    }
    const next: string[] = [];
    for (const match of matches) {
      let names: string[];
      try {
        names = fs.readdirSync(path.resolve(root, match || '.'));
      } catch {
        continue;
      }
      visited += names.length;
      if (visited > MAX_VISITED_ENTRIES) return null;
      if (segment.startsWith('.')) names.push('.', '..');
      for (const name of names) {
        if (name.startsWith('.') && !segment.startsWith('.')) continue;
        if (regexp.test(name)) next.push(path.posix.join(match, name));
      }
    }
    matches = next;
  }
  return matches;
}
