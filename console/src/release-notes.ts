export const LATEST_RELEASE_NOTES = {
  version: '0.45.1',
  highlights: [
    'GPT Realtime 2.1 voice',
    'Archive mail by sender or age',
    'Clearer credit-limit messages',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
