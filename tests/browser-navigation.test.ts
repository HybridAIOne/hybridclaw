import { assertBrowserNavigationUrl } from '@hybridclaw/shared/browser-navigation';
import { expect, test, vi } from 'vitest';

// Deterministic resolver: `.invalid` fails like ENOTFOUND, `empty.test` answers
// nothing, `internal.test` answers a private address, the rest are public.
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (host: string) => {
    if (host.endsWith('.invalid')) {
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), {
        code: 'ENOTFOUND',
      });
    }
    if (host === 'empty.test') return [];
    if (host === 'internal.test') return [{ address: '10.0.0.5', family: 4 }];
    return [{ address: '93.184.216.34', family: 4 }];
  }),
}));

test('browser navigation guard accepts public web URLs and about:blank', async () => {
  await expect(
    assertBrowserNavigationUrl('https://example.com/docs'),
  ).resolves.toEqual(new URL('https://example.com/docs'));
  await expect(assertBrowserNavigationUrl('about:blank')).resolves.toEqual(
    new URL('about:blank'),
  );
});

test('browser navigation guard blocks unsafe schemes and private hosts by default', async () => {
  await expect(
    assertBrowserNavigationUrl('file:///etc/passwd'),
  ).rejects.toThrow(/Unsupported URL protocol/u);
  await expect(
    assertBrowserNavigationUrl('javascript:alert(1)'),
  ).rejects.toThrow(/Unsupported URL protocol/u);
  await expect(
    assertBrowserNavigationUrl('http://127.0.0.1:3000/'),
  ).rejects.toThrow(/browser\.allowPrivateNetwork/u);
  await expect(
    assertBrowserNavigationUrl('http://127.0.0.1:3000/'),
  ).rejects.not.toThrow(/BROWSER_ALLOW_PRIVATE_NETWORK/u);
});

test.each([
  'http://[::ffff:169.254.169.254]/latest/meta-data/',
  'http://[::ffff:127.0.0.1]:3000/',
  'http://[0:0:0:0:0:ffff:a9fe:a9fe]/',
  'http://[::1]:3000/',
  'http://[::]:3000/',
  'http://[::127.0.0.1]/',
  'http://[fd00:ec2::254]/',
  'http://[fe80::1]/',
  'http://[64:ff9b::169.254.169.254]/',
])('browser navigation guard blocks private IPv6 literal %s', async (url) => {
  await expect(assertBrowserNavigationUrl(url)).rejects.toThrow(
    /SSRF guard: private or loopback host/u,
  );
});

test.each([
  'http://localhost.:3000/',
  'http://localhost..:3000/',
  'http://foo.localhost.:3000/',
  'http://LOCALHOST.:3000/',
  'http://printer.local.:3000/',
  'http://internal.test/',
  'http://[2002:7f00:1::1]/',
  'http://[ff02::1]/',
])(
  'browser navigation guard blocks loopback or private host %s',
  async (url) => {
    await expect(assertBrowserNavigationUrl(url)).rejects.toThrow(
      /SSRF guard: private or loopback host/u,
    );
  },
);

test.each(['http://unresolvable.invalid/', 'http://empty.test/'])(
  'browser navigation guard blocks %s when DNS gives no answer',
  async (url) => {
    await expect(assertBrowserNavigationUrl(url)).rejects.toThrow(
      /SSRF guard: DNS lookup failed/u,
    );
    await expect(
      assertBrowserNavigationUrl(url, { allowPrivateNetwork: true }),
    ).resolves.toEqual(new URL(url));
  },
);

test('browser navigation guard accepts public IPv6 literals', async () => {
  await expect(
    assertBrowserNavigationUrl('http://[2606:4700:4700::1111]/'),
  ).resolves.toEqual(new URL('http://[2606:4700:4700::1111]/'));
  await expect(
    assertBrowserNavigationUrl('http://[::ffff:8.8.8.8]/'),
  ).resolves.toEqual(new URL('http://[::ffff:808:808]/'));
});

test('browser navigation guard allows private hosts when explicitly configured', async () => {
  await expect(
    assertBrowserNavigationUrl('http://127.0.0.1:3000/', {
      allowPrivateNetwork: true,
    }),
  ).resolves.toEqual(new URL('http://127.0.0.1:3000/'));
  await expect(
    assertBrowserNavigationUrl('http://[::ffff:127.0.0.1]:3000/', {
      allowPrivateNetwork: true,
    }),
  ).resolves.toEqual(new URL('http://[::ffff:7f00:1]:3000/'));
});

test('browser navigation guard keeps legacy env override as internal fallback', async () => {
  await expect(
    assertBrowserNavigationUrl('http://127.0.0.1:3000/', {
      env: { BROWSER_ALLOW_PRIVATE_NETWORK: 'true' },
    }),
  ).resolves.toEqual(new URL('http://127.0.0.1:3000/'));
});
