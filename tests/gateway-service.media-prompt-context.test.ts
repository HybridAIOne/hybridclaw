import { describe, expect, test } from 'vitest';
import { buildMediaPromptContext } from '../src/gateway/gateway-service.js';

describe('buildMediaPromptContext URL fallback hint', () => {
  test('offers the URL fallback only for Discord CDN attachments', () => {
    const discord = buildMediaPromptContext([
      {
        path: '/discord-media-cache/2026-09-04/photo.png',
        url: 'https://cdn.discordapp.com/attachments/1/2/photo.png',
        originalUrl: 'https://cdn.discordapp.com/attachments/1/2/photo.png',
        mimeType: 'image/png',
        sizeBytes: 10,
        filename: 'photo.png',
      },
    ]);
    expect(discord).toContain('Use Discord CDN MediaUrls as fallback');

    const teams = buildMediaPromptContext([
      {
        path: '/uploaded-media-cache/2026-09-04/original.png',
        url: 'https://smba.trafficmanager.net/de/tenant/v3/attachments/abc/views/original',
        originalUrl:
          'https://smba.trafficmanager.net/de/tenant/v3/attachments/abc/views/original',
        mimeType: 'image/png',
        sizeBytes: 10,
        filename: 'original',
      },
    ]);
    expect(teams).not.toContain('as fallback');
    expect(teams).toContain('cannot be fetched by tools');
  });

  test('tells the model why an attachment did not arrive', () => {
    const context = buildMediaPromptContext([
      {
        path: null,
        url: 'https://smba.trafficmanager.net/de/tenant/v3/attachments/abc/views/original',
        originalUrl:
          'https://smba.trafficmanager.net/de/tenant/v3/attachments/abc/views/original',
        mimeType: null,
        sizeBytes: 0,
        filename: 'original',
        unavailableReason:
          'larger than the 100 MB Teams attachment limit; sending the same file again will not help',
      },
    ]);
    expect(context).toContain(
      'UnavailableMedia: [{"filename":"original","reason":"larger than the 100 MB Teams attachment limit; sending the same file again will not help"}]',
    );
    expect(context).toContain('did NOT reach you');
    expect(context).not.toContain('send it again');
    expect(context).toContain('ImageMediaPaths: []');
  });

  test('omits the unavailable block when every attachment was staged', () => {
    const context = buildMediaPromptContext([
      {
        path: '/uploaded-media-cache/2026-09-04/original.png',
        url: 'https://smba.trafficmanager.net/de/tenant/v3/attachments/abc/views/original',
        originalUrl:
          'https://smba.trafficmanager.net/de/tenant/v3/attachments/abc/views/original',
        mimeType: 'image/png',
        sizeBytes: 10,
        filename: 'original',
      },
    ]);
    expect(context).not.toContain('UnavailableMedia');
  });

  test("tells the model how to coach from a phone's movement analysis", () => {
    const item = (filename: string, mimeType: string) => ({
      path: `/uploaded-media-cache/2026-10-03/${filename}`,
      url: `/api/media/${filename}`,
      originalUrl: `/api/media/${filename}`,
      mimeType,
      sizeBytes: 10,
      filename,
    });
    const movement = buildMediaPromptContext([
      item('IMG_0042.movement.json', 'application/json'),
      item('IMG_0042.movement.jpg', 'image/jpeg'),
    ]);
    expect(movement).toContain("movement analysis the user's phone made");
    expect(movement).toContain('Never claim you watched the video');
    expect(movement).toContain('how to film it next time');

    const other = buildMediaPromptContext([
      item('data.json', 'application/json'),
    ]);
    expect(other).not.toContain('movement analysis');
  });
});
