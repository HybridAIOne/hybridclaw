export const LATEST_RELEASE_NOTES = {
  version: '0.49.0',
  highlights: [
    'Pause new agent writes from the gateway',
    'Review invoice drafts with an optional plugin',
    'Edit hosted images without uploading again',
    'See token trends on smaller screens',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
