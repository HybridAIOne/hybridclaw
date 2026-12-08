export const LATEST_RELEASE_NOTES = {
  version: '0.46.1',
  highlights: [
    'Upload MP4s for editing with ffmpeg',
    'Send hosted uploads directly to the gateway',
    'Open chat PDFs in a separate tab',
    'More reliable Teams delivery reports',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
