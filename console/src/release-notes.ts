export const LATEST_RELEASE_NOTES = {
  version: '0.47.0',
  highlights: [
    'Choose a model pair for each Hy flavour',
    'Load skills from enabled plugins',
    'Enable Gmail sending from the console',
    'Review agent email before sending',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
