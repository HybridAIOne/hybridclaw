import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  artifactUrl,
  executeCommand,
  fetchChatHistory,
  uploadMedia,
} from './chat';

describe('chat API', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['mail.eml', 'message/rfc822', 'message/rfc822'],
    ['original mail.EML', '', 'message/rfc822'],
    ['mail.eml', 'application/octet-stream', 'message/rfc822'],
    ['mail.eml', 'text/html', 'text/html'],
    ['file.bin', '', 'application/octet-stream'],
  ])('uploads %s with browser MIME %j as %s', async (name, type, expected) => {
    const file = new File(['Subject: Synthetic\r\n\r\nTest\r\n'], name, {
      type,
    });
    vi.mocked(fetch).mockResolvedValue(new Response('{}'));

    await uploadMedia('test-token', file);

    expect(fetch).toHaveBeenCalledWith(
      '/api/media/upload',
      expect.objectContaining({
        method: 'POST',
        body: file,
        headers: expect.objectContaining({
          Authorization: 'Bearer test-token',
          'Content-Type': expected,
          'X-Hybridclaw-Filename': encodeURIComponent(name),
        }),
      }),
    );
  });

  it('builds artifact URLs without embedding the auth token', () => {
    expect(artifactUrl('/tmp/report.pdf')).toBe(
      '/api/artifact?path=%2Ftmp%2Freport.pdf',
    );
    expect(artifactUrl('/tmp/report.pdf')).not.toContain('token=');
  });

  it('sends a history cursor with session scope and bearer authentication', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ history: [], nextCursor: null })),
    );
    await fetchChatHistory(
      'test-token',
      'session-a',
      80,
      'user_a',
      'main',
      '42',
    );
    expect(fetch).toHaveBeenCalledWith(
      '/api/history?sessionId=session-a&limit=80&userId=user_a&before=42&agentId=main',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer test-token',
        }),
      }),
    );
  });

  it('posts chat commands through the shared web command payload', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
        },
      }),
    );

    await executeCommand('test-token', 'session-a', 'web-user-1', ['stop']);

    expect(fetch).toHaveBeenCalledWith(
      '/api/command',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer test-token',
          'Content-Type': 'application/json',
        }),
      }),
    );

    const request = vi.mocked(fetch).mock.calls[0]?.[1];
    expect(JSON.parse(String(request?.body))).toEqual({
      sessionId: 'session-a',
      guildId: null,
      channelId: 'web',
      args: ['stop'],
      userId: 'web-user-1',
      username: 'web',
    });
  });
});
