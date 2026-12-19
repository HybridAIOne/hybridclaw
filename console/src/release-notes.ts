export const LATEST_RELEASE_NOTES = {
  version: '0.49.2',
  highlights: [
    'Edit a gallery app by pasting its link in chat',
    'Keep your agent’s model after a restart',
    'Hy checks for changes to your plans',
    'See live Docker build progress',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
