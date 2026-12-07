// `vi.mock('node:dns/promises', () => import('./helpers/public-dns.ts'))` for
// tests that browse made-up hosts: the browser SSRF guard blocks names that do
// not resolve, so every name answers with a public documentation address.
import { vi } from 'vitest';

export const lookup = vi.fn(async () => [
  { address: '93.184.216.34', family: 4 },
]);
