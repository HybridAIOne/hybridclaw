import { expect, test, vi } from 'vitest';
import { useCleanMocks } from './test-utils.js';

useCleanMocks({ resetModules: true, unstubAllGlobals: true });

const url = 'https://93.184.216.34/print';
const masthead =
  '<header><time datetime="2026-12-04">December 4, 2026</time> · ePaper</header>';

async function fetchPage(head: string, article = '', tail = '') {
  const html = `<html><head><title>Field notes</title>${head}</head><body><main>${masthead}<article><h1>Field notes</h1>${article}<p>${'Observations from the survey. '.repeat(30)}</p></article></main>${tail}</body></html>`;
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(html, {
          headers: {
            'Content-Type': 'text/html',
            'Last-Modified': 'Fri, 04 Dec 2026 07:00:00 GMT',
          },
        }),
    ),
  );
  const { webFetch } = await import('../container/src/web-fetch.js');
  return webFetch({ url, maxChars: 100 });
}

function jsonLd(data: unknown) {
  return `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
}

test.each(['array', 'graph'])(
  'reads the canonical article in a JSON-LD %s',
  async (shape) => {
    const nodes = [
      { '@type': 'WebPage', dateModified: '2026-12-04' },
      { '@type': 'NewsArticle', url: '/related', datePublished: '2026-12-04' },
      {
        '@type': ['Article', 'NewsArticle'],
        mainEntityOfPage: { '@id': '/story#page' },
        datePublished: '2025-12-26T20:30:00+05:30',
        dateModified: '2025-12-27',
      },
    ];
    const result = await fetchPage(
      `<link rel="canonical" href="/story"><script type="application/ld+json">{</script>${jsonLd(shape === 'array' ? nodes : { '@graph': nodes })}`,
    );
    expect(result).toMatchObject({
      publishedAt: nodes[2].datePublished,
      modifiedAt: nodes[2].dateModified,
      truncated: true,
    });
    expect(result.text).not.toContain('2025-12-');
  },
);

test.each([false, true])(
  'keeps publisher calendar dates when print metadata has a malformed timezone (large: %s)',
  async (large) => {
    const tail = large ? `<!--${'x'.repeat(1_000_001)}-->` : '';
    const result = await fetchPage(
      '<meta property="article:published_time" content="Dec 26, 2025, 08:02:00 PM IST.000Z"><meta name="article:modified_time" content="Dec 27, 2025, 08:02:00 PM IST+05:30">',
      '',
      tail,
    );
    expect(result).toMatchObject({
      publishedAt: '2025-12-26',
      modifiedAt: '2025-12-27',
    });
  },
);

test('reports publication and modification independently in cached tool output', async () => {
  const result = await fetchPage(
    '',
    '<time itemprop="dateModified" datetime="2025-12-27">Last updated yesterday</time>',
  );
  expect(result.modifiedAt).toBe('2025-12-27');
  expect(result.publishedAt).toBeUndefined();
  const { executeTool } = await import('../container/src/tools.js');
  const output = await executeTool(
    'web_fetch',
    JSON.stringify({ url, maxChars: 100 }),
  );
  const metadata = output.split('\n\n')[0];
  expect(metadata).toContain('Article published: unknown');
  expect(metadata).toContain('Article modified: 2025-12-27');
  expect(metadata).not.toContain('2026-12-04');
  expect(fetch).toHaveBeenCalledOnce();
});

test.each([
  ['masthead alone', '', ''],
  [
    'sidebar story',
    '',
    `<aside>${jsonLd({ '@type': 'NewsArticle', datePublished: '2026-12-04' })}</aside>`,
  ],
  [
    'page and related story',
    jsonLd([
      { '@type': 'WebPage', dateModified: '2026-12-04' },
      { '@type': 'Article', url: '/other', datePublished: '2026-12-04' },
    ]),
    '',
  ],
  [
    'ambiguous articles',
    jsonLd([
      { '@type': 'Article', datePublished: '2026-12-01' },
      { '@type': 'NewsArticle', datePublished: '2026-12-04' },
    ]),
    '',
  ],
  [
    'invalid publisher values',
    '<meta property="article:published_time" content="2026-02-31"><meta property="article:modified_time" content="today">',
    '',
  ],
  [
    'comment and sidebar',
    '<!-- <meta property="article:modified_time" content="2026-12-04"> -->',
    '<aside><time itemprop="datePublished" datetime="2026-12-04"></time></aside>',
  ],
])('leaves article dates unknown for %s', async (_name, head, body) => {
  const result = await fetchPage(head, body);
  expect(result.publishedAt).toBeUndefined();
  expect(result.modifiedAt).toBeUndefined();
});
