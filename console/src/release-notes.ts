export const LATEST_RELEASE_NOTES = {
  version: '0.45.2',
  highlights: [
    'Use a website sign-in once',
    'Confirm browser downloads',
    'Resend interrupted approvals',
    'Cancel voice during mic setup',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
