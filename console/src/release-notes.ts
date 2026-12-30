export const LATEST_RELEASE_NOTES = {
  version: '0.49.4',
  highlights: [
    'Keep saved secrets if the key is missing',
    'Review more checkout actions before purchase',
    'Skip mail checks when nothing has arrived',
    'Download files with non-Latin names',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
