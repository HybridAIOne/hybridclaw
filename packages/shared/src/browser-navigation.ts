/**
 * Pre-navigation SSRF guard for the browser tools and push endpoints: a URL is
 * allowed only when its host is a public IP literal or a name that resolves
 * here to public addresses only. Loopback names in any spelling Chromium
 * accepts, private answers, and names that do not resolve are all blocked.
 * NOT a DNS-rebinding defense (the browser resolves again); that stays with
 * container egress controls. IP ranges live in `private-network.ts`.
 */
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { parseBooleanWithDefault } from './boolean-utils.ts';
import { isPrivateNetworkAddress } from './private-network.ts';

async function browserHostBlockReason(
  hostname: unknown,
): Promise<'private' | 'dns_failure' | null> {
  // URL.hostname keeps IPv6 literals bracketed; unbracket them so they are
  // classified below instead of falling through to a DNS lookup. Chromium
  // treats `localhost.` and `foo.localhost.` as loopback, so trailing dots go
  // before the name checks.
  const host = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, '$1')
    .replace(/\.+$/u, '');
  if (!host) return 'private';
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  ) {
    return 'private';
  }
  if (net.isIP(host) > 0) {
    return isPrivateNetworkAddress(host) ? 'private' : null;
  }
  // A name that does not resolve here is blocked (fail-closed call,
  // 2026-12-04, invariants audit S7): Chromium resolves names its own way
  // (built-in loopback names, its own DNS client), so "no answer" is not
  // evidence of a public host.
  try {
    const resolved = await lookup(host, { all: true, verbatim: true });
    if (resolved.length === 0) return 'dns_failure';
    return resolved.some((entry) => isPrivateNetworkAddress(entry.address))
      ? 'private'
      : null;
  } catch {
    return 'dns_failure';
  }
}

export function browserPrivateNetworkAllowed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return parseBooleanWithDefault(env.BROWSER_ALLOW_PRIVATE_NETWORK, false);
}

export function isAllowedHostlessBrowserNavigationUrl(parsed: URL): boolean {
  return parsed.protocol === 'about:' && parsed.href === 'about:blank';
}

export async function assertBrowserNavigationUrl(
  raw: unknown,
  options: {
    allowPrivateNetwork?: boolean;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<URL> {
  const input = String(raw || '').trim();
  if (!input) {
    throw new Error('url is required');
  }
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(`Invalid URL: ${input}`);
  }

  if (isAllowedHostlessBrowserNavigationUrl(parsed)) {
    return parsed;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }

  const allowPrivate =
    options.allowPrivateNetwork ?? browserPrivateNetworkAllowed(options.env);
  if (allowPrivate) return parsed;
  const blockReason = await browserHostBlockReason(parsed.hostname);
  if (blockReason === 'dns_failure') {
    throw new Error(
      `Navigation blocked by SSRF guard: DNS lookup failed for host (${parsed.hostname}).`,
    );
  }
  if (blockReason === 'private') {
    throw new Error(
      `Navigation blocked by SSRF guard: private or loopback host (${parsed.hostname}). ` +
        'Enable browser.allowPrivateNetwork in /admin/config or run /config set browser.allowPrivateNetwork true, then retry.',
    );
  }
  return parsed;
}
