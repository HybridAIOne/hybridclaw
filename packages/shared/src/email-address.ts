/** Mailbox address normalization shared by channel routing and send approval. */
const EMAIL_ADDRESS_RE = /^[^\s@<>:]+@[^\s@<>:]+$/;

export function normalizeEmailAddress(raw: string): string | null {
  const trimmed = String(raw || '')
    .trim()
    .toLowerCase();
  if (!trimmed) return null;

  const candidate = trimmed
    .replace(/^mailto:/, '')
    .replace(/^.*<([^>]+)>.*$/, '$1')
    .trim();
  if (!candidate || !EMAIL_ADDRESS_RE.test(candidate)) {
    return null;
  }
  return candidate;
}
