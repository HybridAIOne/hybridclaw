export const LATEST_RELEASE_NOTES = {
  version: '0.49.1',
  highlights: [
    'Ask Hy to check once before a deadline',
    'Get an alert only if your condition is met',
    'Cancel or reschedule a check in chat',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
