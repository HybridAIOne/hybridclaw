/**
 * Fetch public text within one timeout and the existing SSRF boundary.
 * Body failures retain HTTP status and error causes; only size limits allow partial output.
 * HTML comments and non-content elements stay out of readable output.
 * Article dates are publisher metadata separate from the bounded page excerpt.
 * Extraction hints distinguish visible challenges from browser-only pages.
 * Unlike browser navigation, this tool never executes page JavaScript.
 */

import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { isPrivateNetworkAddress } from '@hybridclaw/shared/private-network';
import {
  decodeEntities,
  normalizeWhitespace,
  stripTags,
} from '@hybridclaw/shared/provider-wire/web-search-parsers';
import {
  type ArticleDates,
  extractArticleDates,
} from './web-fetch-article-dates.js';
import {
  type FetchText,
  readYouTubeVideo,
  youtubeVideoId,
} from './web-fetch-youtube.js';

const DEFAULT_MAX_CHARS = 50_000;
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;
// One timeout budget covers SSRF DNS checks and fetches across the redirect
// chain, so DNS latency can add up before a response body is read.
const TIMEOUT_MS = 30_000;
const CACHE_TTL_MS = 15 * 60_000; // 15 min
const CACHE_MAX_ENTRIES = 100;
const READABILITY_MAX_HTML_CHARS = 1_000_000;
// 1,000 chars (Codex, 2026-10-31): retain leading status/context without duplicating
// the whole document; full-page inspection remains a browser operation.
const PAGE_CONTEXT_MAX_CHARS = 1_000;
const ESCALATION_MIN_TEXT_CHARS = 200;
const ESCALATION_MIN_HTML_CHARS = 5_000;
// 1,000 chars (Benedikt Koehler, 2026-09-25): challenge pages carry almost no
// visible text, while a real page that loads a script from
// cdnjs.cloudflare.com must not be reported as bot-blocked.
const BOT_BLOCKED_MAX_TEXT_CHARS = 1_000;
const BOT_BLOCKED_PATTERNS = [
  'access denied',
  'bot detected',
  'captcha',
  'cf-chl-',
  'checking your browser',
  'cloudflare',
  'just a moment',
  'attention required',
  'verification required',
];
const JAVASCRIPT_REQUIRED_PATTERNS = [
  'enable javascript',
  'javascript required',
  'requires javascript',
  'turn on javascript',
];
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
export const BOT_USER_AGENT =
  'hybridclaw/1.0 (+https://github.com/hybridaione/hybridclaw; AI assistant bot)';

function createWebFetchTimeoutError(): Error {
  const error = new Error(`Web fetch timed out after ${TIMEOUT_MS}ms`);
  error.name = 'TimeoutError';
  return error;
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : createWebFetchTimeoutError();
}

function rejectOnAbort<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
    if (signal.aborted) onAbort();
  });
}

interface CacheEntry {
  value: WebFetchResult;
  expiresAt: number;
}

type HostBlockReason = 'private' | 'dns_failure';

const cache = new Map<string, CacheEntry>();

function readCache(key: string): WebFetchResult | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function writeCache(key: string, value: WebFetchResult): void {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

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

function removeNonContentHtml(value: string): string {
  const lower = value.toLowerCase();
  const commentEnd = /--!?>/g;
  let output = '';
  let cursor = 0;
  while (cursor < value.length) {
    const openStart = value.indexOf('<', cursor);
    if (openStart < 0) break;
    output += value.slice(cursor, openStart);
    if (value.startsWith('<!--', openStart)) {
      if (value[openStart + 4] === '>') {
        cursor = openStart + 5;
      } else if (value.startsWith('->', openStart + 4)) {
        cursor = openStart + 6;
      } else {
        commentEnd.lastIndex = openStart + 4;
        const end = commentEnd.exec(value);
        if (!end) return output;
        cursor = end.index + end[0].length;
      }
      continue;
    }
    const openEnd = findHtmlTagEnd(value, openStart + 1);
    if (openEnd < 0) return output;
    const tag = /^<(script|style|noscript)(?=[ \t\r\n\f/>])/i.exec(
      value.slice(openStart, openEnd + 1),
    );
    if (!tag) {
      output += value.slice(openStart, openEnd + 1);
      cursor = openEnd + 1;
      continue;
    }
    const closePrefix = `</${tag[1].toLowerCase()}`;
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

function htmlToMarkdown(
  html: string,
  baseUrl: string,
  linksDecoded = false,
): { text: string; title?: string } {
  let text = removeNonContentHtml(html);
  const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? normalizeWhitespace(stripTags(titleMatch[1]))
    : undefined;

  // Links
  text = text.replace(
    /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_, href, body) => {
      const label = normalizeWhitespace(stripTags(body));
      let destination = linksDecoded ? href : decodeEntities(href);
      try {
        destination = new URL(destination, baseUrl).href;
      } catch {
        // Preserve malformed destinations without losing the article.
      }
      // The final stripTags pass decodes entities once more.
      const escapedDestination = destination.replace(/&/g, '&amp;');
      return label ? `[${label}](${escapedDestination})` : escapedDestination;
    },
  );

  // Headings
  text = text.replace(
    /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_, level, body) => {
      const prefix = '#'.repeat(Math.max(1, Math.min(6, parseInt(level, 10))));
      return `\n${prefix} ${normalizeWhitespace(stripTags(body))}\n`;
    },
  );

  // List items
  text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, body) => {
    const label = normalizeWhitespace(stripTags(body));
    return label ? `\n- ${label}` : '';
  });

  // Block breaks
  text = text
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(
      /<\/(p|div|section|article|header|footer|table|tr|ul|ol)>/gi,
      '\n',
    );

  text = stripTags(text);
  text = normalizeWhitespace(text);
  return { text, title };
}

function markdownToText(markdown: string): string {
  let text = markdown;
  text = text.replace(/!\[[^\]]*]\([^)]+\)/g, '');
  text = text.replace(/\[([^\]]+)]\([^)]+\)/g, '$1');
  text = text.replace(/```[\s\S]*?```/g, (block) =>
    block.replace(/```[^\n]*\n?/g, '').replace(/```/g, ''),
  );
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^\s*[-*+]\s+/gm, '');
  text = text.replace(/^\s*\d+\.\s+/gm, '');
  return normalizeWhitespace(text);
}

let readabilityDeps:
  | Promise<{
      Readability: typeof import('@mozilla/readability').Readability;
      parseHTML: typeof import('linkedom').parseHTML;
    }>
  | undefined;

function loadReadabilityDeps() {
  if (!readabilityDeps) {
    readabilityDeps = Promise.all([
      import('@mozilla/readability'),
      import('linkedom'),
    ]).then(([r, l]) => ({
      Readability: r.Readability,
      parseHTML: l.parseHTML,
    }));
  }
  return readabilityDeps;
}

interface ReadableContent {
  text: string;
  title?: string;
  articleText?: string;
  articleDates?: ArticleDates;
}

async function extractReadableContent(
  html: string,
  url: string,
  extractMode: 'markdown' | 'text',
): Promise<ReadableContent> {
  let articleDates: ArticleDates | undefined;
  // Fallback: simple regex-based conversion
  const fallback = (): ReadableContent => {
    const rendered = htmlToMarkdown(html, url);
    return {
      ...rendered,
      text:
        extractMode === 'text' ? markdownToText(rendered.text) : rendered.text,
      articleDates,
    };
  };

  try {
    const { Readability, parseHTML } = await loadReadabilityDeps();
    if (html.length > READABILITY_MAX_HTML_CHARS) {
      const end = html.search(/<\/head\s*>/i);
      if (end >= 0 && end < READABILITY_MAX_HTML_CHARS) {
        articleDates = extractArticleDates(
          parseHTML(`${html.slice(0, end)}</head></html>`).document,
          url,
        );
      }
      return fallback();
    }
    const { document } = parseHTML(html);
    articleDates = extractArticleDates(document, url);
    try {
      (document as { baseURI?: string }).baseURI = url;
    } catch {
      /* best-effort */
    }

    const style = document.createElement('div').style;
    const isHidden = (node: Element): boolean => {
      style.cssText = node.getAttribute('style') ?? '';
      return (
        node.hasAttribute('hidden') ||
        node.getAttribute('aria-hidden') === 'true' ||
        style.display === 'none' ||
        style.visibility === 'hidden'
      );
    };
    const main = [...document.querySelectorAll('main, [role="main"]')].find(
      (element) => {
        for (
          let node: Element | null = element;
          node;
          node = node.parentElement
        ) {
          if (isHidden(node)) return false;
        }
        return true;
      },
    );
    let pageContext = '';
    if (main) {
      const context = main.cloneNode(true) as typeof main;
      for (const node of context.querySelectorAll('*')) {
        if (
          node.matches(
            'script,style,noscript,nav,footer,aside,[role="navigation"]',
          ) ||
          isHidden(node)
        )
          node.remove();
      }
      pageContext = htmlToMarkdown(context.innerHTML, url, true).text.slice(
        0,
        PAGE_CONTEXT_MAX_CHARS,
      );
    }

    // Short headings beside inline controls look like link-heavy boilerplate to
    // Readability's div cleanup. Preserve their structure and visibility metadata.
    for (const heading of document.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      const group = heading.parentElement;
      if (
        group?.tagName !== 'DIV' ||
        ![...group.children].every(
          (child) => child === heading || child.matches('a,span,small,button'),
        )
      )
        continue;
      const header = document.createElement('header');
      for (const attribute of group.attributes) {
        header.setAttribute(attribute.name, attribute.value);
      }
      header.append(...group.childNodes);
      group.replaceWith(header);
    }

    const reader = new Readability(document, { charThreshold: 0 });
    const parsed = reader.parse();
    if (!parsed?.content) return fallback();

    const title = parsed.title || undefined;
    const articleContext = `${title ?? ''} ${parsed.textContent ?? ''}`;
    const contextPrefix =
      pageContext &&
      !normalizeForDetection(articleContext).includes(
        normalizeForDetection(markdownToText(pageContext)),
      )
        ? `Page context (leading excerpt):
${extractMode === 'text' ? markdownToText(pageContext) : pageContext}

Article:
`
        : '';
    if (extractMode === 'text') {
      const text = normalizeWhitespace(parsed.textContent ?? '');
      return text
        ? { text: contextPrefix + text, title, articleText: text, articleDates }
        : fallback();
    }
    const rendered = htmlToMarkdown(parsed.content, url, true);
    return {
      text: contextPrefix + rendered.text,
      title: title ?? rendered.title,
      articleText: markdownToText(rendered.text),
      articleDates,
    };
  } catch {
    return fallback();
  }
}

async function readResponseText(
  res: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  try {
    return await readResponseBody(res, maxBytes, signal);
  } catch (error) {
    if (signal.aborted) throw abortError(signal);
    const details: string[] = [];
    const seen = new Set<Error>();
    let current = error;
    while (current instanceof Error && !seen.has(current)) {
      seen.add(current);
      const code =
        'code' in current && typeof current.code === 'string'
          ? ` [${current.code}]`
          : '';
      details.push(`${current.message}${code}`);
      current = current.cause;
    }
    throw new Error(
      `Web fetch response body failed (HTTP ${res.status}): ${details.join('; caused by: ') || String(error)}`,
      { cause: error },
    );
  }
}

async function readResponseBody(
  res: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  const body = res.body;
  if (body && typeof body === 'object' && 'getReader' in body) {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let bytesRead = 0;
    let truncated = false;
    const parts: string[] = [];
    const cancelOnAbort = () => {
      void reader.cancel(abortError(signal)).catch(() => {});
    };
    signal.addEventListener('abort', cancelOnAbort, { once: true });
    if (signal.aborted) cancelOnAbort();

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (signal.aborted) throw abortError(signal);
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        let chunk = value;
        if (bytesRead + chunk.byteLength > maxBytes) {
          const remaining = Math.max(0, maxBytes - bytesRead);
          if (remaining <= 0) {
            truncated = true;
            break;
          }
          chunk = chunk.subarray(0, remaining);
          truncated = true;
        }

        bytesRead += chunk.byteLength;
        parts.push(decoder.decode(chunk, { stream: true }));
        if (truncated || bytesRead >= maxBytes) {
          truncated = true;
          break;
        }
      }
    } catch (error) {
      if (signal.aborted) throw abortError(signal);
      throw error;
    } finally {
      signal.removeEventListener('abort', cancelOnAbort);
      if (truncated) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
      }
    }

    parts.push(decoder.decode());
    return { text: parts.join(''), truncated };
  }

  const text = await rejectOnAbort(res.text(), signal);
  return { text, truncated: false };
}

async function fetchWithRedirects(
  url: string,
  maxRedirects: number,
  signal: AbortSignal,
  userAgent: string,
  headers: Record<string, string> = {},
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = (await assertFetchUrl(url)).toString();
  for (let i = 0; i <= maxRedirects; i++) {
    const res = await fetch(currentUrl, {
      redirect: 'manual',
      headers: {
        Accept: 'text/markdown, text/html;q=0.9, */*;q=0.1',
        'User-Agent': userAgent,
        'Accept-Language': 'en-US,en;q=0.9',
        ...headers,
      },
      signal,
    });

    const location = res.headers.get('location');
    if (location && res.status >= 300 && res.status < 400) {
      currentUrl = (
        await assertFetchUrl(new URL(location, currentUrl))
      ).toString();
      continue;
    }
    return { response: res, finalUrl: currentUrl };
  }
  throw new Error(`Too many redirects (max ${maxRedirects})`);
}

function normalizeHostname(hostname: string): string {
  const normalized = hostname.trim().toLowerCase();
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    return normalized.slice(1, -1);
  }
  return normalized;
}

async function getHostBlockReason(
  hostname: string,
): Promise<HostBlockReason | null> {
  const host = normalizeHostname(hostname);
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

  try {
    // This pre-connection DNS check blocks obvious private targets, but it is
    // not a complete DNS rebinding defense. Keep container/network egress
    // controls in place for defense in depth.
    const resolved = await lookup(host, { all: true, verbatim: true });
    if (resolved.length === 0) return 'dns_failure';
    return resolved.some((entry) => isPrivateNetworkAddress(entry.address))
      ? 'private'
      : null;
  } catch {
    return 'dns_failure';
  }
}

async function assertFetchUrl(raw: string | URL): Promise<URL> {
  let parsedUrl: URL;
  try {
    parsedUrl = raw instanceof URL ? raw : new URL(raw);
  } catch {
    throw new Error('Invalid URL: must be http or https');
  }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error('Invalid URL: must be http or https');
  }
  const blockReason = await getHostBlockReason(parsedUrl.hostname);
  if (blockReason === 'dns_failure') {
    throw new Error(
      `Web fetch blocked by SSRF guard: DNS lookup failed for host (${parsedUrl.hostname}).`,
    );
  }
  if (blockReason === 'private') {
    throw new Error(
      `Web fetch blocked by SSRF guard: private or loopback host (${parsedUrl.hostname}).`,
    );
  }
  return parsedUrl;
}

function normalizeForDetection(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function includesAny(haystack: string, needles: readonly string[]): boolean {
  for (const needle of needles) {
    if (haystack.includes(needle)) return true;
  }
  return false;
}

// Readability drops navigation wrappers. Keep next links visible, but rel=next
// can point to a sibling document rather than another page of the same list.
function findNextPageUrl(html: string, baseUrl: string): string | undefined {
  for (const [tag] of html.matchAll(/<(?:a|link)\b[^>]*>/gi)) {
    const isNext =
      /\brel\s*=\s*["'][^"']*\bnext\b/i.test(tag) ||
      /\b(?:class|aria-label)\s*=\s*["'][^"']*\b(?:pagination-next|next[ -]page)\b/i.test(
        tag,
      );
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!isNext || !href) continue;
    try {
      const url = new URL(decodeEntities(href), baseUrl);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return url.href;
      }
    } catch {
      // Ignore malformed hrefs and keep looking.
    }
  }
  return undefined;
}

function isCloudflareChallenge(res: Response): boolean {
  return res.status === 403 && res.headers.get('cf-mitigated') === 'challenge';
}

function detectEscalationHint(params: {
  status: number;
  contentType: string;
  body: string;
  extractedText: string;
}): WebFetchEscalationHint | undefined {
  const normalizedBody = normalizeForDetection(params.body);
  const visibleBody = normalizeForDetection(
    decodeEntities(stripTags(removeNonContentHtml(params.body))),
  );
  const normalizedExtracted = normalizeForDetection(params.extractedText);
  if (
    params.status === 403 ||
    params.status === 429 ||
    (normalizedExtracted.length < BOT_BLOCKED_MAX_TEXT_CHARS &&
      includesAny(visibleBody, BOT_BLOCKED_PATTERNS))
  ) {
    return 'bot_blocked';
  }

  const isHtml = params.contentType.toLowerCase().includes('text/html');
  if (!isHtml) return undefined;

  if (
    /<noscript[\s\S]{0,2000}javascript[\s\S]{0,2000}<\/noscript>/i.test(
      params.body,
    ) ||
    includesAny(normalizedBody, JAVASCRIPT_REQUIRED_PATTERNS)
  ) {
    return 'javascript_required';
  }

  if (
    /<div[^>]+id=["'](?:root|app|__next)["'][^>]*>\s*<\/div>/i.test(
      params.body,
    ) &&
    normalizeForDetection(params.extractedText).length <
      ESCALATION_MIN_TEXT_CHARS
  ) {
    return 'spa_shell_only';
  }

  if (normalizedExtracted.length === 0) {
    return 'empty_extraction';
  }

  if (
    normalizedExtracted.length < ESCALATION_MIN_TEXT_CHARS &&
    params.body.length > ESCALATION_MIN_HTML_CHARS
  ) {
    return 'boilerplate_only';
  }

  return undefined;
}

export type WebFetchEscalationHint =
  | 'javascript_required'
  | 'empty_extraction'
  | 'spa_shell_only'
  | 'bot_blocked'
  | 'boilerplate_only';

export interface WebFetchResult extends ArticleDates {
  url: string;
  finalUrl: string;
  status: number;
  contentType?: string;
  title?: string;
  extractMode: string;
  extractor: string;
  truncated: boolean;
  length: number;
  fetchedAt: string;
  tookMs: number;
  text: string;
  cached?: boolean;
  warning?: string;
  escalationHint?: WebFetchEscalationHint;
  nextPageUrl?: string;
}

function binaryResponseError(url: string, response: Response): Error {
  const declaredBytes = Number(response.headers.get('content-length'));
  const sizeHint =
    Number.isSafeInteger(declaredBytes) && declaredBytes > 0
      ? ` Declared size: ${declaredBytes} bytes.`
      : '';
  const next = {
    name: 'http_request',
    arguments: { method: 'GET', url, responseArtifact: {} },
  };
  return new Error(
    `web_fetch cannot decode this binary response as text.${sizeHint} Download it with an available artifact tool and a bounded maxResponseBytes large enough for the file, then inspect the saved file with read or an appropriate permitted skill. If http_request is offered, use: ${JSON.stringify(next)}`,
  );
}

export async function webFetch(params: {
  url: string;
  extractMode?: 'markdown' | 'text';
  maxChars?: number;
}): Promise<WebFetchResult> {
  const extractMode = params.extractMode ?? 'markdown';
  const maxChars = Math.max(
    100,
    Math.min(params.maxChars ?? DEFAULT_MAX_CHARS, DEFAULT_MAX_CHARS),
  );

  // Check cache
  const cacheKey = `fetch:${params.url}:${extractMode}:${maxChars}`;
  const cached = readCache(cacheKey);
  if (cached) return { ...cached, cached: true };

  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(createWebFetchTimeoutError()),
    TIMEOUT_MS,
  );
  const operation = (async (): Promise<WebFetchResult> => {
    // The initial fetch and optional Cloudflare retry share one overall timeout
    // budget; we intentionally do not reset the timer per attempt.
    const doFetch = (userAgent: string) =>
      fetchWithRedirects(
        params.url,
        MAX_REDIRECTS,
        controller.signal,
        userAgent,
      );

    const videoId = youtubeVideoId(params.url);
    if (videoId) {
      const fetchText: FetchText = async (url, headers) => {
        const { response } = await fetchWithRedirects(
          url,
          MAX_REDIRECTS,
          controller.signal,
          BROWSER_USER_AGENT,
          headers,
        );
        const body = await readResponseText(
          response,
          MAX_RESPONSE_BYTES,
          controller.signal,
        );
        return { status: response.status, text: body.text };
      };
      const video = await readYouTubeVideo(videoId, fetchText);
      const truncated = video.text.length > maxChars;
      const text = truncated ? video.text.slice(0, maxChars) : video.text;
      const result: WebFetchResult = {
        url: params.url,
        finalUrl: `https://www.youtube.com/watch?v=${videoId}`,
        status: 200,
        contentType: 'text/markdown',
        title: video.title,
        extractMode,
        extractor: video.extractor,
        truncated,
        length: text.length,
        fetchedAt: new Date().toISOString(),
        tookMs: Date.now() - start,
        text,
        escalationHint: video.browserMayHelp ? 'empty_extraction' : undefined,
      };
      writeCache(cacheKey, result);
      return result;
    }

    let { response: res, finalUrl } = await doFetch(BROWSER_USER_AGENT);
    if (isCloudflareChallenge(res)) {
      void res.body?.cancel().catch(() => {});
      ({ response: res, finalUrl } = await doFetch(BOT_USER_AGENT));
    }

    const contentType =
      res.headers.get('content-type') ?? 'application/octet-stream';
    const normalizedContentType =
      contentType.split(';')[0]?.trim().toLowerCase() ||
      'application/octet-stream';
    if (
      normalizedContentType === 'application/pdf' ||
      (/^(?:image|audio|video)\//.test(normalizedContentType) &&
        !normalizedContentType.endsWith('+xml'))
    ) {
      void res.body?.cancel().catch(() => {});
      if (!res.ok)
        throw new Error(`Web fetch failed (${res.status}): ${res.statusText}`);
      throw binaryResponseError(finalUrl, res);
    }
    const bodyResult = await readResponseText(
      res,
      MAX_RESPONSE_BYTES,
      controller.signal,
    );
    const body = bodyResult.text;
    if (body.startsWith('%PDF-') || body.includes('\0'))
      throw binaryResponseError(finalUrl, res);

    let title: string | undefined;
    let extractor = 'raw';
    let text = body;
    let nextPageUrl: string | undefined;
    let articleText: string | undefined;
    let articleDates: ArticleDates | undefined;

    if (contentType.includes('text/markdown')) {
      extractor = 'cf-markdown';
      if (extractMode === 'text') text = markdownToText(body);
    } else if (normalizedContentType === 'text/html') {
      const readable = await extractReadableContent(
        body,
        finalUrl,
        extractMode,
      );
      text = readable.text;
      title = readable.title;
      articleText = readable.articleText;
      articleDates = readable.articleDates;
      extractor = 'readability';
      nextPageUrl = findNextPageUrl(body, finalUrl);
    } else if (contentType.includes('application/json')) {
      try {
        text = JSON.stringify(JSON.parse(body), null, 2);
        extractor = 'json';
      } catch {
        extractor = 'raw';
      }
    }

    // Supplemental context must not conceal short or blocked article extraction.
    const extractedText =
      articleText ?? (extractMode === 'text' ? text : markdownToText(text));
    const escalationHint = detectEscalationHint({
      status: res.status,
      contentType: normalizedContentType,
      body,
      extractedText,
    });

    if (!res.ok && !escalationHint) {
      throw new Error(`Web fetch failed (${res.status}): ${res.statusText}`);
    }

    // Truncate
    const truncated = text.length > maxChars;
    if (truncated) text = text.slice(0, maxChars);

    const warnings: string[] = [];
    if (!res.ok) warnings.push(`HTTP ${res.status} ${res.statusText}.`);
    if (bodyResult.truncated)
      warnings.push(
        `Response body truncated after ${MAX_RESPONSE_BYTES} bytes.`,
      );
    const warning = warnings.length > 0 ? warnings.join(' ') : undefined;

    const result: WebFetchResult = {
      url: params.url,
      finalUrl,
      status: res.status,
      contentType: normalizedContentType,
      title,
      ...articleDates,
      extractMode,
      extractor,
      truncated: truncated || bodyResult.truncated,
      length: text.length,
      fetchedAt: new Date().toISOString(),
      tookMs: Date.now() - start,
      text,
      warning,
      escalationHint,
      nextPageUrl,
    };

    writeCache(cacheKey, result);
    return result;
  })();

  try {
    return await rejectOnAbort(operation, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
