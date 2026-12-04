/**
 * Gateway-side web fact-check transport for `/second-opinion`.
 *
 * Reads effective per-agent + global config via `resolveWebSearchRuntimeConfig`,
 * uses the shared `@hybridclaw/shared/provider-wire/web-search-parsers` codecs
 * across all `SearchProviderName` backends, routes SearXNG bearer SecretRefs
 * through `consumeSecretHandleForHttp`, and guards excerpt fetches with the
 * shared public-host SSRF check and response-size cap. NOT the sandboxed
 * container `web_search` tool (`container/src/web-search.ts`).
 */
import {
  type SearchProviderName,
  WEB_SEARCH_PROVIDER_NAMES,
  type WebSearchConfig,
} from '@hybridclaw/contracts/web-search-config';
import {
  BRAVE_SEARCH_ENDPOINT,
  BROWSER_USER_AGENT,
  buildSearxngSearchUrl,
  DUCKDUCKGO_SEARCH_ENDPOINT,
  dedupeResults,
  PERPLEXITY_SEARCH_ENDPOINT,
  parseBraveSearchResponse,
  parseDuckDuckGoHtml,
  parsePerplexitySearchResponse,
  parseSearxngSearchResponse,
  parseTavilySearchResponse,
  type SearchResult,
  stripTags,
  TAVILY_SEARCH_ENDPOINT,
} from '@hybridclaw/shared/provider-wire/web-search-parsers';
import { consumeSecretHandleForHttp } from '../gateway/gateway-http-proxy.js';
import { resolveWebSearchRuntimeConfig } from '../infra/web-search-runtime-config.js';
import { lookupPublicHostAddresses } from '../security/public-https-fetch.js';
import { resolveSecretHandleInput } from '../security/secret-refs.js';

export type SecondOpinionWebSearchProvider = SearchProviderName;

export type SecondOpinionWebSearchResult = Omit<SearchResult, 'rawContent'> & {
  fetchedExcerpt?: string;
};

export interface SecondOpinionWebSearchEvidence {
  provider: SecondOpinionWebSearchProvider;
  queries: string[];
  results: SecondOpinionWebSearchResult[];
}

const SECOND_OPINION_SEARCH_TIMEOUT_MS = 30_000;
const SECOND_OPINION_FETCH_TIMEOUT_MS = 10_000;
const SECOND_OPINION_SEARCH_RESULT_LIMIT = 10;
const SECOND_OPINION_FETCH_EXCERPT_LIMIT = 1200;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_EXCERPT_REDIRECTS = 3;
const PROVIDER_NAME_SET = new Set<string>(WEB_SEARCH_PROVIDER_NAMES);

function findHtmlTagEnd(value: string, start: number): number {
  let quote = '';
  for (let index = start; index < value.length; index += 1) {
    const character = value[index];
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return index;
    }
  }
  return -1;
}

function removeRawHtmlElement(value: string, tagName: string): string {
  const lower = value.toLowerCase();
  const openPrefix = `<${tagName}`;
  const closePrefix = `</${tagName}`;
  let output = '';
  let cursor = 0;
  while (cursor < value.length) {
    let openStart = lower.indexOf(openPrefix, cursor);
    while (
      openStart >= 0 &&
      ![' ', '\t', '\r', '\n', '>', '/'].includes(
        lower[openStart + openPrefix.length] || '',
      )
    ) {
      openStart = lower.indexOf(openPrefix, openStart + openPrefix.length);
    }
    if (openStart < 0) break;
    output += value.slice(cursor, openStart);
    const openEnd = findHtmlTagEnd(value, openStart + openPrefix.length);
    if (openEnd < 0) return output;

    let closeStart = lower.indexOf(closePrefix, openEnd + 1);
    while (
      closeStart >= 0 &&
      ![' ', '\t', '\r', '\n', '>'].includes(
        lower[closeStart + closePrefix.length] || '',
      )
    ) {
      closeStart = lower.indexOf(closePrefix, closeStart + closePrefix.length);
    }
    if (closeStart < 0) return output;
    const closeEnd = findHtmlTagEnd(value, closeStart + closePrefix.length);
    if (closeEnd < 0) return output;
    cursor = closeEnd + 1;
  }
  return output + value.slice(cursor);
}

function removeRawHtmlElements(value: string): string {
  return removeRawHtmlElement(removeRawHtmlElement(value, 'script'), 'style');
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function buildTavilyBody(
  query: string,
  config: WebSearchConfig,
): Record<string, unknown> {
  return {
    query,
    max_results: SECOND_OPINION_SEARCH_RESULT_LIMIT,
    search_depth: config.tavilySearchDepth,
    include_answer: false,
    include_images: false,
    include_raw_content: true,
  };
}

async function fetchWithTimeout(
  url: string | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
  options: { rejectOversize?: boolean; label?: string } = {},
): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (options.rejectOversize && Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(
        `${options.label ?? 'Response'} exceeded ${maxBytes} bytes.`,
      );
    }
    return text.slice(0, maxBytes);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (totalBytes + value.byteLength > maxBytes) {
        if (options.rejectOversize) {
          throw new Error(
            `${options.label ?? 'Response'} exceeded ${maxBytes} bytes.`,
          );
        }
        const remaining = maxBytes - totalBytes;
        if (remaining > 0) {
          text += decoder.decode(value.subarray(0, remaining), {
            stream: false,
          });
        }
        return text;
      }
      totalBytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function readBoundedJson(
  response: Response,
  providerLabel: string,
): Promise<unknown> {
  const text = await readBoundedText(response, MAX_RESPONSE_BYTES, {
    rejectOversize: true,
    label: `${providerLabel} search response`,
  });
  return JSON.parse(text) as unknown;
}

async function searchBrave(
  query: string,
  config: WebSearchConfig,
): Promise<SecondOpinionWebSearchResult[]> {
  const apiKey = (config.braveApiKey || '').trim();
  if (!apiKey) throw new Error('Brave is not configured');
  const url = new URL(BRAVE_SEARCH_ENDPOINT);
  url.searchParams.set('q', query);
  url.searchParams.set('count', String(SECOND_OPINION_SEARCH_RESULT_LIMIT));

  const response = await fetchWithTimeout(
    url,
    {
      headers: {
        Accept: 'application/json',
        'User-Agent': BROWSER_USER_AGENT,
        'X-Subscription-Token': apiKey,
      },
    },
    SECOND_OPINION_SEARCH_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new Error(`Brave search failed with HTTP ${response.status}.`);
  }
  return parseBraveSearchResponse(await readBoundedJson(response, 'Brave'));
}

async function searchPerplexity(
  query: string,
  config: WebSearchConfig,
): Promise<SecondOpinionWebSearchResult[]> {
  const apiKey = (config.perplexityApiKey || '').trim();
  if (!apiKey) throw new Error('Perplexity is not configured');
  const response = await fetchWithTimeout(
    PERPLEXITY_SEARCH_ENDPOINT,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': BROWSER_USER_AGENT,
      },
      body: JSON.stringify({
        query,
        max_results: SECOND_OPINION_SEARCH_RESULT_LIMIT,
      }),
    },
    SECOND_OPINION_SEARCH_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new Error(`Perplexity search failed with HTTP ${response.status}.`);
  }
  return parsePerplexitySearchResponse(
    await readBoundedJson(response, 'Perplexity'),
  );
}

async function searchTavily(
  query: string,
  config: WebSearchConfig,
): Promise<SecondOpinionWebSearchResult[]> {
  const apiKey = (config.tavilyApiKey || '').trim();
  if (!apiKey) throw new Error('Tavily is not configured');
  const response = await fetchWithTimeout(
    TAVILY_SEARCH_ENDPOINT,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildTavilyBody(query, config)),
    },
    SECOND_OPINION_SEARCH_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new Error(`Tavily search failed with HTTP ${response.status}.`);
  }
  return parseTavilySearchResponse(
    await readBoundedJson(response, 'Tavily'),
  ).map(({ rawContent, ...result }) =>
    rawContent
      ? {
          ...result,
          fetchedExcerpt: collapseWhitespace(rawContent).slice(
            0,
            SECOND_OPINION_FETCH_EXCERPT_LIMIT,
          ),
        }
      : result,
  );
}

function buildSearxngHeaders(params: {
  baseUrl: string;
  config: WebSearchConfig;
  agentId?: string;
  sessionId?: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': BROWSER_USER_AGENT,
  };
  if (!params.config.searxngBearerTokenRef) return headers;

  const handle = resolveSecretHandleInput(params.config.searxngBearerTokenRef, {
    path: 'web.search.searxngBearerTokenRef',
    required: true,
    sinkKind: 'http',
  });
  if (!handle) return headers;

  const host = new URL(params.baseUrl).hostname;
  const auth = consumeSecretHandleForHttp(
    handle,
    {
      sessionId: params.sessionId,
      agentId: params.agentId,
      host,
      selector: 'Authorization',
    },
    'Authorization',
    'Bearer',
  );
  headers[auth.header] = auth.value;
  return headers;
}

async function searchSearxng(
  query: string,
  baseUrl: string,
  headers: Record<string, string>,
): Promise<SecondOpinionWebSearchResult[]> {
  const url = buildSearxngSearchUrl({
    baseUrl,
    query,
    count: SECOND_OPINION_SEARCH_RESULT_LIMIT,
  });
  const response = await fetchWithTimeout(
    url,
    { headers },
    SECOND_OPINION_SEARCH_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new Error(`SearXNG search failed with HTTP ${response.status}.`);
  }
  return parseSearxngSearchResponse(await readBoundedJson(response, 'SearXNG'));
}

async function searchDuckDuckGo(
  query: string,
): Promise<SecondOpinionWebSearchResult[]> {
  const url = new URL(DUCKDUCKGO_SEARCH_ENDPOINT);
  url.searchParams.set('q', query);
  const response = await fetchWithTimeout(
    url,
    {
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': BROWSER_USER_AGENT,
      },
    },
    SECOND_OPINION_SEARCH_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new Error(`DuckDuckGo search failed with HTTP ${response.status}.`);
  }
  return parseDuckDuckGoHtml(
    await readBoundedText(response, MAX_RESPONSE_BYTES),
  );
}

interface SearchProviderSession {
  config: WebSearchConfig;
  agentId?: string;
  sessionId?: string;
  searxngHeaders?: Record<string, string>;
}

async function searchProvider(
  provider: SecondOpinionWebSearchProvider,
  query: string,
  session: SearchProviderSession,
): Promise<SecondOpinionWebSearchResult[]> {
  switch (provider) {
    case 'brave':
      return searchBrave(query, session.config);
    case 'perplexity':
      return searchPerplexity(query, session.config);
    case 'tavily':
      return searchTavily(query, session.config);
    case 'searxng': {
      const baseUrl = (session.config.searxngBaseUrl || '').trim();
      if (!baseUrl) throw new Error('SearXNG is not configured');
      // Resolve the bearer SecretRef once per run (not once per query).
      if (!session.searxngHeaders) {
        session.searxngHeaders = buildSearxngHeaders({
          baseUrl,
          config: session.config,
          agentId: session.agentId,
          sessionId: session.sessionId,
        });
      }
      return searchSearxng(query, baseUrl, session.searxngHeaders);
    }
    case 'duckduckgo':
      return searchDuckDuckGo(query);
  }
}

function normalizeProvider(
  value: unknown,
): SecondOpinionWebSearchProvider | 'auto' | null {
  const normalized = String(value || '')
    .trim()
    .toLowerCase();
  if (normalized === 'auto') return 'auto';
  if (PROVIDER_NAME_SET.has(normalized)) {
    return normalized as SecondOpinionWebSearchProvider;
  }
  return null;
}

function buildProviderChain(
  config: WebSearchConfig,
): SecondOpinionWebSearchProvider[] {
  const mode = normalizeProvider(config.provider) ?? 'auto';
  const seen = new Set<SecondOpinionWebSearchProvider>();
  const providers: SecondOpinionWebSearchProvider[] = [];
  const add = (provider: SecondOpinionWebSearchProvider) => {
    if (seen.has(provider)) return;
    seen.add(provider);
    providers.push(provider);
  };

  if (mode === 'auto') {
    if ((config.braveApiKey || '').trim()) add('brave');
    if ((config.perplexityApiKey || '').trim()) add('perplexity');
    if ((config.tavilyApiKey || '').trim()) add('tavily');
    if ((config.searxngBaseUrl || '').trim()) add('searxng');
  } else {
    add(mode);
    for (const fallback of config.fallbackProviders) {
      const provider = normalizeProvider(fallback);
      if (provider && provider !== 'auto') add(provider);
    }
  }

  add('duckduckgo');
  return providers;
}

function htmlToExcerpt(value: string): string {
  const withoutScripts = removeRawHtmlElements(value);
  return collapseWhitespace(stripTags(withoutScripts)).slice(
    0,
    SECOND_OPINION_FETCH_EXCERPT_LIMIT,
  );
}

async function assertPublicExcerptUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error(`blocked_url:${parsed.origin}`);
  }
  await lookupPublicHostAddresses(parsed.hostname);
  return parsed;
}

async function fetchExcerpt(url: string): Promise<string> {
  let currentUrl = await assertPublicExcerptUrl(url);
  for (let hop = 0; hop <= MAX_EXCERPT_REDIRECTS; hop += 1) {
    const response = await fetchWithTimeout(
      currentUrl,
      {
        headers: {
          Accept: 'text/html,text/plain,application/json',
          'User-Agent': BROWSER_USER_AGENT,
        },
        redirect: 'manual',
      },
      SECOND_OPINION_FETCH_TIMEOUT_MS,
    );
    if (
      response.status >= 300 &&
      response.status < 400 &&
      hop < MAX_EXCERPT_REDIRECTS
    ) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) return '';
      currentUrl = await assertPublicExcerptUrl(
        new URL(location, currentUrl).toString(),
      );
      continue;
    }
    if (!response.ok) return '';
    return htmlToExcerpt(await readBoundedText(response, MAX_RESPONSE_BYTES));
  }
  return '';
}

async function attachFetchedExcerpts(
  results: SecondOpinionWebSearchResult[],
): Promise<SecondOpinionWebSearchResult[]> {
  const enriched: SecondOpinionWebSearchResult[] = [];
  for (const result of results) {
    if (result.fetchedExcerpt) {
      enriched.push(result);
      continue;
    }
    try {
      const fetchedExcerpt = await fetchExcerpt(result.url);
      enriched.push({
        ...result,
        ...(fetchedExcerpt ? { fetchedExcerpt } : {}),
      });
    } catch {
      enriched.push(result);
    }
  }
  return enriched;
}

export async function runSecondOpinionWebSearch(params: {
  queries: string[];
  agentId?: string;
  sessionId?: string;
}): Promise<SecondOpinionWebSearchEvidence> {
  const queries = params.queries
    .map((query) => collapseWhitespace(query).slice(0, 500))
    .filter(Boolean)
    .slice(0, 5);
  if (queries.length === 0) {
    throw new Error(
      'Second opinion web fact-check requires model-generated search queries.',
    );
  }

  const config = resolveWebSearchRuntimeConfig(params.agentId);
  const session: SearchProviderSession = {
    config,
    agentId: params.agentId,
    sessionId: params.sessionId,
  };
  const failures: string[] = [];
  for (const provider of buildProviderChain(config)) {
    try {
      const results: SecondOpinionWebSearchResult[] = [];
      for (const query of queries) {
        results.push(...(await searchProvider(provider, query, session)));
        const deduped = dedupeResults(results);
        if (deduped.length >= SECOND_OPINION_SEARCH_RESULT_LIMIT) {
          return {
            provider,
            queries,
            results: await attachFetchedExcerpts(
              deduped.slice(0, SECOND_OPINION_SEARCH_RESULT_LIMIT),
            ),
          };
        }
      }
      const deduped = dedupeResults(results).slice(
        0,
        SECOND_OPINION_SEARCH_RESULT_LIMIT,
      );
      if (deduped.length > 0) {
        return {
          provider,
          queries,
          results: await attachFetchedExcerpts(deduped),
        };
      }
      failures.push(`${provider}: no results`);
    } catch (error) {
      failures.push(
        `${provider}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  throw new Error(
    `Second opinion web fact-check search failed for all providers (${failures.join(' | ')}). Configure BRAVE_API_KEY, PERPLEXITY_API_KEY, TAVILY_API_KEY, or SearXNG, or allow DuckDuckGo access.`,
  );
}
