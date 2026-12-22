export const LATEST_RELEASE_NOTES = {
  version: '0.49.3',
  highlights: [
    'Set reasoning effort for each agent',
    'Get generated files in the same email reply',
    'EU routing prefers Mistral 5 when available',
    'See cache usage for each model call',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
