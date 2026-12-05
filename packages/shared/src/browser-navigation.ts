import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { parseBooleanWithDefault } from './boolean-utils.ts';
import { isPrivateNetworkAddress } from './private-network.ts';

export async function isPrivateBrowserHost(
  hostname: unknown,
): Promise<boolean> {
  // URL.hostname keeps IPv6 literals bracketed; unbracket them so they are
  // classified below instead of falling through to a DNS lookup.
  const host = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, '$1');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  ) {
    return true;
  }
  if (net.isIP(host) > 0) return isPrivateNetworkAddress(host);
  try {
    const resolved = await lookup(host, { all: true, verbatim: true });
    if (resolved.length === 0) return false;
    return resolved.some((entry) => isPrivateNetworkAddress(entry.address));
  } catch {
    return false;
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
  if (!allowPrivate && (await isPrivateBrowserHost(parsed.hostname))) {
    throw new Error(
      `Navigation blocked by SSRF guard: private or loopback host (${parsed.hostname}). ` +
        'Enable browser.allowPrivateNetwork in /admin/config or run /config set browser.allowPrivateNetwork true, then retry.',
    );
  }
  return parsed;
}
