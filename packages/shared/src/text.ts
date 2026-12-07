/**
 * Single-line text previews for logs, audit rows, prompts and status lines.
 *
 * `truncateInline` collapses whitespace runs to one space, trims, and returns
 * at most `maxChars` characters, ending in `…` when it cut. It is not
 * width-aware (ANSI or wide glyphs; see `src/utils/ansi.ts`) and does not
 * keep line breaks.
 */
export function truncateInline(value: string, maxChars: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;
  if (maxChars <= 0) return '';
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}
