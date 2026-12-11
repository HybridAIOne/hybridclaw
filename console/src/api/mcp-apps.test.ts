import { describe, expect, it } from 'vitest';
import { readMcpAppDocument } from './mcp-apps';

const item = {
  uri: 'ui://weather/forecast.html',
  mimeType: 'text/html;profile=mcp-app',
};

describe('readMcpAppDocument', () => {
  it('reads a document sent as text or as base64, with what it declares', () => {
    expect(
      readMcpAppDocument({
        contents: [
          { uri: 'ui://weather/notes', mimeType: 'text/plain', text: 'no' },
          {
            ...item,
            text: '<p>Grüße</p>',
            _meta: {
              ui: {
                csp: { connectDomains: ['https://a.example'] },
                prefersBorder: false,
              },
            },
          },
        ],
      }),
    ).toEqual({
      html: '<p>Grüße</p>',
      csp: { connectDomains: ['https://a.example'] },
      prefersBorder: false,
    });
    expect(
      readMcpAppDocument({
        contents: [{ ...item, blob: 'PHA+R3LDvMOfZTwvcD4=' }],
      }),
    ).toEqual({ html: '<p>Grüße</p>', csp: undefined, prefersBorder: true });
  });

  it.each([
    ['no contents', {}],
    [
      'only other media types',
      { contents: [{ ...item, mimeType: 'text/html', text: '<p>x</p>' }] },
    ],
    ['neither text nor blob', { contents: [item] }],
    ['a blob that is not base64', { contents: [{ ...item, blob: '%%%' }] }],
  ])('finds no document in a result with %s', (_label, result) => {
    expect(readMcpAppDocument(result)).toBeNull();
  });
});
