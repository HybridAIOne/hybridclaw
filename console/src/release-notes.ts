export const LATEST_RELEASE_NOTES = {
  version: '0.48.0',
  highlights: [
    'Open interactive MCP Apps in web chat',
    'Backtest ETF portfolios against a benchmark',
    'Look up public data by region',
    'See one notice per failed routine',
  ],
} as const;

export function getReleaseHighlights(version: string): readonly string[] {
  return version === LATEST_RELEASE_NOTES.version
    ? LATEST_RELEASE_NOTES.highlights
    : [];
}
