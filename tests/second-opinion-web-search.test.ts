import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.doUnmock('node:dns/promises');
  vi.doUnmock('../src/agents/agent-registry.js');
  vi.doUnmock('../src/config/config.js');
  vi.doUnmock('../src/gateway/gateway-secret-injection.js');
  vi.doUnmock('../src/security/runtime-secrets.js');
  vi.doUnmock('../src/security/secret-leak-corpus.js');
});

function mockPublicDns(
  resolver: (
    hostname: string,
  ) => Promise<Array<{ address: string; family: 4 | 6 }>> = async () => [
    { address: '93.184.216.34', family: 4 },
  ],
) {
  vi.doMock('node:dns/promises', () => ({
    lookup: vi.fn((hostname: string) => resolver(hostname)),
  }));
}

function mockWebSearchConfig(params: {
  provider?: string;
  fallbackProviders?: string[];
  braveApiKey?: string;
  perplexityApiKey?: string;
  tavilyApiKey?: string;
  searxngBaseUrl?: string;
  searxngBearerTokenRef?: { source: 'store'; id: string };
  agentWebSearch?: Record<
    string,
    {
      searxngBaseUrl?: string;
      searxngBearerTokenRef?: { source: 'store'; id: string };
    }
  >;
  dnsLookup?: (
    hostname: string,
  ) => Promise<Array<{ address: string; family: 4 | 6 }>>;
}) {
  mockPublicDns(params.dnsLookup);
  vi.doMock('../src/config/config.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/config/config.js')
    >('../src/config/config.js');
    return {
      ...actual,
      BRAVE_API_KEY: params.braveApiKey ?? '',
      PERPLEXITY_API_KEY: params.perplexityApiKey ?? '',
      TAVILY_API_KEY: params.tavilyApiKey ?? '',
      WEB_SEARCH_PROVIDER: params.provider ?? 'auto',
      WEB_SEARCH_FALLBACK_PROVIDERS: params.fallbackProviders ?? [],
      WEB_SEARCH_SEARXNG_BASE_URL: params.searxngBaseUrl ?? '',
      WEB_SEARCH_SEARXNG_BEARER_TOKEN_REF: params.searxngBearerTokenRef,
      WEB_SEARCH_TAVILY_SEARCH_DEPTH: 'advanced',
    };
  });
  vi.doMock('../src/agents/agent-registry.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/agents/agent-registry.js')
    >('../src/agents/agent-registry.js');
    return {
      ...actual,
      getAgentById: vi.fn((agentId: string) => {
        const webSearch = params.agentWebSearch?.[agentId];
        return webSearch ? { id: agentId, webSearch } : undefined;
      }),
    };
  });
}

function requestUrl(input: string | URL | Request): string {
  return input instanceof Request ? input.url : String(input);
}

test('second-opinion web search uses Brave when configured without Tavily', async () => {
  mockWebSearchConfig({ braveApiKey: 'brave-key' });
  const fetchMock = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.startsWith('https://api.search.brave.com/')) {
        expect(init?.headers).toMatchObject({
          'X-Subscription-Token': 'brave-key',
        });
        return new Response(
          JSON.stringify({
            web: {
              results: [
                {
                  title: 'Brave Source',
                  url: 'https://example.com/brave',
                  description: 'Brave snippet',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://example.com/brave') {
        return new Response(
          '<html><body><script >malicious()</script ><style >hidden</style ><main>Fetched Brave evidence body.</main></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  );
  vi.stubGlobal('fetch', fetchMock);

  const { runSecondOpinionWebSearch } = await import(
    '../src/commands/second-opinion-web-search.ts'
  );
  const evidence = await runSecondOpinionWebSearch({
    queries: ['brave query'],
  });

  expect(evidence.provider).toBe('brave');
  expect(evidence.results).toEqual([
    {
      title: 'Brave Source',
      url: 'https://example.com/brave',
      snippet: 'Brave snippet',
      fetchedExcerpt: 'Fetched Brave evidence body.',
    },
  ]);
});

test('second-opinion web search falls back to DuckDuckGo with no search API keys', async () => {
  mockWebSearchConfig({});
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = requestUrl(input);
    if (url.startsWith('https://html.duckduckgo.com/html/')) {
      return new Response(
        `
        <html><body>
          <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fduck">Duck Source</a>
          <a class="result__snippet">Duck snippet</a>
        </body></html>
        `,
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }
    if (url === 'https://example.com/duck') {
      return new Response(
        '<html><body><article>Fetched DuckDuckGo evidence body.</article></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { runSecondOpinionWebSearch } = await import(
    '../src/commands/second-opinion-web-search.ts'
  );
  const evidence = await runSecondOpinionWebSearch({
    queries: ['duck query'],
  });

  expect(evidence.provider).toBe('duckduckgo');
  expect(evidence.results).toEqual([
    {
      title: 'Duck Source',
      url: 'https://example.com/duck',
      snippet: 'Duck snippet',
      fetchedExcerpt: 'Fetched DuckDuckGo evidence body.',
    },
  ]);
});

test('second-opinion web search uses Tavily raw content as the fetched excerpt', async () => {
  mockWebSearchConfig({ tavilyApiKey: 'tavily-key', provider: 'tavily' });
  const fetchMock = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url === 'https://api.tavily.com/search') {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          query: 'tavily query',
          include_raw_content: true,
        });
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Tavily Source',
                url: 'https://example.com/tavily',
                content: 'Tavily snippet',
                raw_content: 'Raw\n\nTavily   evidence body.',
              },
              {
                title: 'Long Tavily Source',
                url: 'https://example.com/tavily-long',
                content: 'Long snippet',
                raw_content: `Long\n\n${'x'.repeat(3000)}`,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  );
  vi.stubGlobal('fetch', fetchMock);

  const { runSecondOpinionWebSearch } = await import(
    '../src/commands/second-opinion-web-search.ts'
  );
  const evidence = await runSecondOpinionWebSearch({
    queries: ['tavily query'],
  });

  expect(evidence.provider).toBe('tavily');
  expect(evidence.results).toEqual([
    {
      title: 'Tavily Source',
      url: 'https://example.com/tavily',
      snippet: 'Tavily snippet',
      fetchedExcerpt: 'Raw Tavily evidence body.',
    },
    {
      title: 'Long Tavily Source',
      url: 'https://example.com/tavily-long',
      snippet: 'Long snippet',
      fetchedExcerpt: `Long ${'x'.repeat(1195)}`,
    },
  ]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('second-opinion web search uses Perplexity when configured in auto mode', async () => {
  mockWebSearchConfig({ perplexityApiKey: 'perplexity-key' });
  const fetchMock = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url === 'https://api.perplexity.ai/search') {
        expect(init?.method).toBe('POST');
        expect(init?.headers).toMatchObject({
          Authorization: 'Bearer perplexity-key',
          'Content-Type': 'application/json',
        });
        expect(JSON.parse(String(init?.body))).toEqual({
          query: 'perplexity query',
          max_results: 10,
        });
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Perplexity Source',
                url: 'https://example.com/perplexity',
                snippet: 'Perplexity snippet',
                date: '2026-05-01',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://example.com/perplexity') {
        return new Response(
          '<html><body><p>Perplexity page body.</p></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  );
  vi.stubGlobal('fetch', fetchMock);

  const { runSecondOpinionWebSearch } = await import(
    '../src/commands/second-opinion-web-search.ts'
  );
  const evidence = await runSecondOpinionWebSearch({
    queries: ['perplexity query'],
  });

  expect(evidence.provider).toBe('perplexity');
  expect(evidence.results).toEqual([
    {
      title: 'Perplexity Source',
      url: 'https://example.com/perplexity',
      snippet: 'Perplexity snippet',
      age: '2026-05-01',
      fetchedExcerpt: 'Perplexity page body.',
    },
  ]);
});

test('second-opinion web search resolves SearXNG bearer SecretRef once through the gateway secret gate and supports per-agent overrides', async () => {
  mockWebSearchConfig({
    provider: 'auto',
    agentWebSearch: {
      'agent-custom': {
        searxngBaseUrl: 'https://agent-search.example.com/searxng/',
        searxngBearerTokenRef: { source: 'store', id: 'SEARXNG_TOKEN' },
      },
    },
  });
  vi.doMock('../src/security/runtime-secrets.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/security/runtime-secrets.js')
    >('../src/security/runtime-secrets.js');
    return {
      ...actual,
      readStoredRuntimeSecret: vi.fn((id: string) =>
        id === 'SEARXNG_TOKEN' ? 'test-searxng-secret' : undefined,
      ),
    };
  });
  const recordResolvedMock = vi.fn();
  const recordUnsafeEscapedMock = vi.fn();
  const rememberLeakScanMock = vi.fn();
  vi.doMock('../src/gateway/gateway-secret-injection.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/gateway/gateway-secret-injection.js')
    >('../src/gateway/gateway-secret-injection.js');
    return {
      ...actual,
      recordSecretResolved: recordResolvedMock,
      recordSecretUnsafeEscaped: recordUnsafeEscapedMock,
    };
  });
  vi.doMock('../src/security/secret-leak-corpus.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/security/secret-leak-corpus.js')
    >('../src/security/secret-leak-corpus.js');
    return {
      ...actual,
      rememberResolvedSecretForLeakScan: rememberLeakScanMock,
    };
  });

  const fetchMock = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.startsWith('https://agent-search.example.com/searxng/search?')) {
        const parsed = new URL(url);
        expect(parsed.searchParams.get('format')).toBe('json');
        expect(init?.headers).toMatchObject({
          Authorization: 'Bearer test-searxng-secret',
          Accept: 'application/json',
        });
        const q = parsed.searchParams.get('q');
        return new Response(
          JSON.stringify({
            results: [
              {
                title: `<b>SearXNG ${q}</b>`,
                url: `https://example.com/${encodeURIComponent(q || '')}`,
                content: 'SearXNG &amp; snippet',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://example.com/')) {
        return new Response('<main>SearXNG body.</main>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  );
  vi.stubGlobal('fetch', fetchMock);

  const { runSecondOpinionWebSearch } = await import(
    '../src/commands/second-opinion-web-search.ts'
  );
  const evidence = await runSecondOpinionWebSearch({
    queries: ['query-one', 'query-two'],
    agentId: 'agent-custom',
    sessionId: 'sess_second_opinion',
  });

  expect(evidence.provider).toBe('searxng');
  expect(evidence.results).toHaveLength(2);
  expect(evidence.results[0]).toEqual({
    title: 'SearXNG query-one',
    url: 'https://example.com/query-one',
    snippet: 'SearXNG & snippet',
    fetchedExcerpt: 'SearXNG body.',
  });
  // Resolved and audited once across both queries, and registered for leak scan.
  expect(recordResolvedMock).toHaveBeenCalledTimes(1);
  expect(recordResolvedMock).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'sess_second_opinion',
      secretSource: 'store',
      secretId: 'SEARXNG_TOKEN',
      sinkKind: 'http',
      host: 'agent-search.example.com',
      selector: 'Authorization',
    }),
  );
  expect(recordUnsafeEscapedMock).toHaveBeenCalledTimes(1);
  expect(rememberLeakScanMock).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'sess_second_opinion',
      secretId: 'SEARXNG_TOKEN',
      value: 'test-searxng-secret',
    }),
  );
});

test('second-opinion web search refuses a gateway-credential SecretRef on SearXNG and falls back', async () => {
  mockWebSearchConfig({
    provider: 'searxng',
    searxngBaseUrl: 'https://search.example.com/searxng/',
    searxngBearerTokenRef: { source: 'store', id: 'GATEWAY_API_TOKEN' },
  });
  vi.doMock('../src/security/runtime-secrets.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/security/runtime-secrets.js')
    >('../src/security/runtime-secrets.js');
    return {
      ...actual,
      readStoredRuntimeSecret: vi.fn(() => 'should-never-be-sent'),
    };
  });
  const recordResolvedMock = vi.fn();
  vi.doMock('../src/gateway/gateway-secret-injection.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/gateway/gateway-secret-injection.js')
    >('../src/gateway/gateway-secret-injection.js');
    return {
      ...actual,
      recordSecretResolved: recordResolvedMock,
    };
  });

  const fetchedUrls: string[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = requestUrl(input);
    fetchedUrls.push(url);
    if (url.startsWith('https://html.duckduckgo.com/html/')) {
      return new Response(
        '<a class="result__a" href="https://example.com/fallback">Fallback Source</a><a class="result__snippet">Fallback snippet</a>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }
    if (url === 'https://example.com/fallback') {
      return new Response('<p>Fallback body.</p>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    throw new Error(`Unexpected fetch (SearXNG must be refused): ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { runSecondOpinionWebSearch } = await import(
    '../src/commands/second-opinion-web-search.ts'
  );
  const evidence = await runSecondOpinionWebSearch({
    queries: ['gateway credential ref'],
    agentId: 'main',
    sessionId: 'sess_denied',
  });

  expect(evidence.provider).toBe('duckduckgo');
  expect(evidence.results[0]?.title).toBe('Fallback Source');
  expect(recordResolvedMock).not.toHaveBeenCalled();
  expect(fetchedUrls.some((url) => url.includes('search.example.com'))).toBe(
    false,
  );
});

test('second-opinion web search fails SearXNG closed when bearer SecretRef is missing and falls back', async () => {
  mockWebSearchConfig({
    provider: 'searxng',
    searxngBaseUrl: 'https://search.example.com/searxng/',
    searxngBearerTokenRef: { source: 'store', id: 'MISSING_SEARXNG_TOKEN' },
  });
  vi.doMock('../src/security/runtime-secrets.js', async () => {
    const actual = await vi.importActual<
      typeof import('../src/security/runtime-secrets.js')
    >('../src/security/runtime-secrets.js');
    return {
      ...actual,
      readStoredRuntimeSecret: vi.fn(() => undefined),
    };
  });

  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = requestUrl(input);
    if (url.startsWith('https://html.duckduckgo.com/html/')) {
      return new Response(
        '<a class="result__a" href="https://example.com/fallback">Fallback Source</a><a class="result__snippet">Fallback snippet</a>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }
    if (url === 'https://example.com/fallback') {
      return new Response('<p>Fallback body.</p>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    throw new Error(`Unexpected fetch (SearXNG should not be called): ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { runSecondOpinionWebSearch } = await import(
    '../src/commands/second-opinion-web-search.ts'
  );
  const evidence = await runSecondOpinionWebSearch({
    queries: ['missing secret query'],
  });

  expect(evidence.provider).toBe('duckduckgo');
  expect(evidence.results[0]?.title).toBe('Fallback Source');
});

test('second-opinion excerpt fetching blocks private/loopback hosts and private redirects', async () => {
  mockWebSearchConfig({
    braveApiKey: 'brave-key',
    dnsLookup: async (hostname) => {
      if (hostname === 'internal.example.com') {
        return [{ address: '10.0.0.5', family: 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });

  const fetchedUrls: string[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = requestUrl(input);
    fetchedUrls.push(url);
    if (url.startsWith('https://api.search.brave.com/')) {
      return new Response(
        JSON.stringify({
          web: {
            results: [
              {
                title: 'Loopback Target',
                url: 'http://127.0.0.1:9090/admin',
                description: 'Loopback snippet',
              },
              {
                title: 'Private DNS Target',
                url: 'https://internal.example.com/secret',
                description: 'Internal snippet',
              },
              {
                title: 'Redirect To Metadata',
                url: 'https://redirect.example.com/hop',
                description: 'Redirect snippet',
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === 'https://redirect.example.com/hop') {
      return new Response(null, {
        status: 302,
        headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
      });
    }
    throw new Error(`SSRF target must not be fetched: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const { runSecondOpinionWebSearch } = await import(
    '../src/commands/second-opinion-web-search.ts'
  );
  const evidence = await runSecondOpinionWebSearch({
    queries: ['ssrf check'],
  });

  expect(evidence.results).toEqual([
    {
      title: 'Loopback Target',
      url: 'http://127.0.0.1:9090/admin',
      snippet: 'Loopback snippet',
    },
    {
      title: 'Private DNS Target',
      url: 'https://internal.example.com/secret',
      snippet: 'Internal snippet',
    },
    {
      title: 'Redirect To Metadata',
      url: 'https://redirect.example.com/hop',
      snippet: 'Redirect snippet',
    },
  ]);
  expect(fetchedUrls.some((url) => url.includes('127.0.0.1'))).toBe(false);
  expect(fetchedUrls.some((url) => url.includes('internal.example.com'))).toBe(
    false,
  );
  expect(fetchedUrls.some((url) => url.includes('169.254.169.254'))).toBe(
    false,
  );
});
