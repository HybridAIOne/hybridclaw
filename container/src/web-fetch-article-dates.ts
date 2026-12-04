/**
 * Publisher dates belong to the fetched article. Keep publication and revision
 * independent of the fetch clock, page furniture and dates on related stories.
 */
import { isRecord } from '@hybridclaw/shared/primitive-values';

export interface ArticleDates {
  publishedAt?: string;
  modifiedAt?: string;
}

function isArticle(type: unknown): boolean {
  return (
    typeof type === 'string' &&
    /^(?:https?:\/\/schema\.org\/)?(?:[A-Za-z]*Article|(?:Live)?BlogPosting|Report)$/.test(
      type,
    )
  );
}

function articleDate(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > 100) return undefined;
  const value = input.trim();
  const iso =
    /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.exec(
      value,
    );
  if (iso) {
    const day = new Date(iso[1]);
    if (
      Number.isFinite(day.getTime()) &&
      day.toISOString().startsWith(iso[1]) &&
      Number.isFinite(Date.parse(value))
    )
      return value;
  }
  // Some print editions append a malformed timezone to an unambiguous date.
  // Retain only the publisher's calendar day in that case.
  const named =
    /^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?) (\d{1,2}), (\d{4})(?=$|,? \d{1,2}:)/i.exec(
      value,
    );
  if (!named) return undefined;
  const day = new Date(`${named[0]} 00:00:00 GMT`);
  return day.getUTCDate() === Number(named[2])
    ? day.toISOString().slice(0, 10)
    : undefined;
}

function pageUrl(value: unknown, base: string): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const url = URL.parse(value, base);
  if (!url) return undefined;
  url.hash = '';
  return url.href;
}

function articleMarkup(doc: Document): Element | undefined {
  const articles = [
    ...doc.querySelectorAll('article, [itemscope][itemtype]'),
  ].filter(
    (node) =>
      (node.tagName === 'ARTICLE' ||
        isArticle(node.getAttribute('itemtype'))) &&
      !node.closest('aside, nav, footer') &&
      !node.parentElement?.closest('article'),
  );
  return articles.length === 1 ? articles[0] : undefined;
}

export function extractArticleDates(doc: Document, url: string): ArticleDates {
  const meta = (property: string) =>
    articleDate(
      doc
        .querySelector(
          `head meta[property="${property}"], head meta[name="${property}"]`,
        )
        ?.getAttribute('content'),
    );
  const publishedAt = meta('article:published_time');
  const modifiedAt = meta('article:modified_time');
  if (publishedAt && modifiedAt) return { publishedAt, modifiedAt };

  const canonical = pageUrl(
    doc.querySelector('head link[rel="canonical"]')?.getAttribute('href'),
    url,
  );
  const page = pageUrl(url, url);
  const matches: Record<string, unknown>[] = [];
  const unidentified: Record<string, unknown>[] = [];
  for (const script of doc.querySelectorAll(
    'script[type="application/ld+json"]',
  )) {
    if (script.closest('aside, nav, template, noscript, article article'))
      continue;
    let data: unknown;
    try {
      data = JSON.parse(script.textContent ?? '');
    } catch {
      continue;
    }
    const nodes = (Array.isArray(data) ? data : [data]).flatMap((node) =>
      isRecord(node) && Array.isArray(node['@graph']) ? node['@graph'] : [node],
    );
    for (const node of nodes) {
      if (!isRecord(node)) continue;
      const type = node['@type'];
      if (!(Array.isArray(type) ? type : [type]).some(isArticle)) continue;
      const main = node.mainEntityOfPage;
      const identity =
        node.url ?? (isRecord(main) ? main['@id'] : main) ?? node['@id'];
      if (identity === undefined) unidentified.push(node);
      else {
        const id = pageUrl(identity, url);
        if (id && (id === page || id === canonical)) matches.push(node);
      }
    }
  }
  const candidates = matches.length ? matches : unidentified;
  const article = candidates.length === 1 ? candidates[0] : undefined;
  const dates = {
    publishedAt: publishedAt ?? articleDate(article?.datePublished),
    modifiedAt: modifiedAt ?? articleDate(article?.dateModified),
  };
  if (dates.publishedAt && dates.modifiedAt) return dates;
  const scope = articleMarkup(doc);
  const itemDate = (property: string) => {
    for (const tag of scope?.querySelectorAll(`[itemprop~="${property}"]`) ??
      []) {
      if (
        tag.parentElement?.closest('article, [itemscope]') !== scope ||
        tag.closest('aside, nav')
      )
        continue;
      const date = articleDate(
        tag.getAttribute('content') ??
          tag.getAttribute('datetime') ??
          tag.textContent,
      );
      if (date) return date;
    }
    return undefined;
  };
  return {
    publishedAt: dates.publishedAt ?? itemDate('datePublished'),
    modifiedAt: dates.modifiedAt ?? itemDate('dateModified'),
  };
}
