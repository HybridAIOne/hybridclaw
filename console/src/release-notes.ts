export const LATEST_RELEASE_NOTES = {
  version: '0.46.0',
  highlights: [
    'Attach original emails in chat',
    'Choose a model per scheduled task',
    'Review browser orders before purchase',
    'Send from connected IMAP mailboxes',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
