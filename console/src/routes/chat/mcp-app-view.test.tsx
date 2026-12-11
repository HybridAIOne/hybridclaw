import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchMcpAppCall, requestMcpApp } from '../../api/mcp-apps';
import { McpAppView } from './mcp-app-view';

vi.mock('../../api/mcp-apps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/mcp-apps')>()),
  fetchMcpAppCall: vi.fn(),
  requestMcpApp: vi.fn(),
}));

const call = {
  server: 'weather',
  tool: 'show_forecast',
  resourceUri: 'ui://weather/forecast.html',
  arguments: { city: 'Berlin' },
  result: { content: [{ type: 'text', text: '12 °C' }] },
};
const artifact = {
  path: '/workspace/mcp-apps/show-forecast-1a2b3c4d.json',
  filename: 'show-forecast.json',
  mimeType: 'application/vnd.hybridai.mcp-app+json',
};

beforeEach(() => {
  vi.mocked(fetchMcpAppCall).mockReset().mockResolvedValue(call);
  vi.mocked(requestMcpApp)
    .mockReset()
    .mockResolvedValue({
      contents: [
        {
          uri: call.resourceUri,
          mimeType: 'text/html;profile=mcp-app',
          text: '<p>view</p>',
          _meta: {
            ui: { csp: { connectDomains: ['https://api.weather.example'] } },
          },
        },
      ],
    });
});

describe('McpAppView', () => {
  it('draws the view in a sandboxed frame under the policy its resource declares', async () => {
    render(<McpAppView artifact={artifact} token="token-1" />);

    const frame = await screen.findByTitle('show_forecast view');

    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(frame.getAttribute('src')).toBe(
      `/api/mcp-apps/frame?csp=${encodeURIComponent(
        JSON.stringify({ connectDomains: ['https://api.weather.example'] }),
      ).replace(/%20/g, '+')}`,
    );
    expect(requestMcpApp).toHaveBeenCalledWith(
      'token-1',
      call,
      'resources/read',
      { uri: call.resourceUri },
      expect.any(AbortSignal),
    );
  });

  it('hands the frame page the document when the page asks for it', async () => {
    render(<McpAppView artifact={artifact} token="token-1" />);
    const frame = (await screen.findByTitle(
      'show_forecast view',
    )) as HTMLIFrameElement;
    const posted = vi
      .spyOn(frame.contentWindow as Window, 'postMessage')
      .mockImplementation(() => undefined);

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { method: 'ui/notifications/sandbox-proxy-ready' },
        source: frame.contentWindow,
      }),
    );

    expect(posted).toHaveBeenCalledWith(
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/sandbox-resource-ready',
        params: { html: '<p>view</p>' },
      },
      '*',
    );
  });

  it('gives up reading the document of a view that is removed first', async () => {
    vi.mocked(requestMcpApp).mockReturnValue(new Promise(() => {}));
    const { unmount } = render(
      <McpAppView artifact={artifact} token="token-1" />,
    );
    await waitFor(() => expect(requestMcpApp).toHaveBeenCalled());
    const left = vi.mocked(requestMcpApp).mock.calls[0][4] as AbortSignal;
    expect(left.aborted).toBe(false);

    unmount();

    expect(left.aborted).toBe(true);
  });

  it('grows to the height the view reports, and stops answering once it is removed', async () => {
    const { unmount } = render(
      <McpAppView artifact={artifact} token="token-1" />,
    );
    const frame = (await screen.findByTitle(
      'show_forecast view',
    )) as HTMLIFrameElement;
    const view = frame.contentWindow as Window;
    const posted = vi.spyOn(view, 'postMessage').mockImplementation(() => {});
    const say = (data: Record<string, unknown>) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { jsonrpc: '2.0', ...data },
            source: view,
          }),
        );
      });

    say({ method: 'ui/notifications/initialized' });
    say({ method: 'ui/notifications/size-changed', params: { height: 412 } });
    expect(frame.style.height).toBe('412px');

    posted.mockClear();
    unmount();
    say({ id: 1, method: 'ping' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(posted).not.toHaveBeenCalled();
  });

  it.each([
    [
      'its artifact is not an app call',
      () => vi.mocked(fetchMcpAppCall).mockResolvedValue(null),
    ],
    [
      'its server refuses the document',
      () => vi.mocked(requestMcpApp).mockRejectedValue(new Error('502')),
    ],
    [
      'the resource is not a view document',
      () =>
        vi.mocked(requestMcpApp).mockResolvedValue({
          contents: [
            { uri: call.resourceUri, mimeType: 'text/plain', text: 'x' },
          ],
        }),
    ],
  ])('says so, without a frame, when %s', async (_label, arrange) => {
    arrange();
    const { container } = render(
      <McpAppView artifact={artifact} token="token-1" />,
    );

    await waitFor(() =>
      expect(screen.getByText('This view could not be loaded.')).toBeTruthy(),
    );
    expect(container.querySelector('iframe')).toBeNull();
  });
});
