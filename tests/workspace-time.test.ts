import {
  currentDateStampInTimezone,
  extractUserTimezone,
} from '@hybridclaw/shared/workspace-time';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => vi.unstubAllEnvs());
test('empty timezone does not consume the next USER.md field', () => {
  expect(
    extractUserTimezone('**Timezone:** \n**Notes:** example'),
  ).toBeUndefined();
});
test('blank and invalid user zones use inherited host TZ around midnight', () => {
  vi.stubEnv('TZ', 'America/Los_Angeles');
  const now = new Date('2026-09-08T00:30:00Z');
  expect(currentDateStampInTimezone(undefined, now)).toBe('2026-09-07');
  expect(currentDateStampInTimezone('Invalid/Zone', now)).toBe('2026-09-07');
  expect(currentDateStampInTimezone('Europe/Berlin', now)).toBe('2026-09-08');
});

test('the zone is the first word of the USER.md line', () => {
  const zoneOf = (line: string) =>
    extractUserTimezone(`- **Timezone:** ${line}\n`);
  expect(
    zoneOf('Europe/Berlin (inferred from location; confirm if needed)'),
  ).toBe('Europe/Berlin');
  expect(zoneOf('America/New_York, EST')).toBe('America/New_York');
  expect(zoneOf('`Asia/Tokyo`')).toBe('Asia/Tokyo');
  expect(zoneOf('_(optional)_')).toBeUndefined();
});
