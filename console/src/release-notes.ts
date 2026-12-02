export const LATEST_RELEASE_NOTES = {
  version: '0.45.3',
  highlights: [
    'Clearer browser takeover status',
    'More reliable channel restarts',
    'Cancel pending sign-ins',
    'Recover unread chat turns',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
