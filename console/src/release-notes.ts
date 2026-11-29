export const LATEST_RELEASE_NOTES = {
  version: '0.45.0',
  highlights: [
    'Connect Microsoft Teams through HybridAI',
    'Receive scheduled messages in Teams',
    'Pause unread Feed and Ideas tasks',
    'Wait for a busy container worker',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
