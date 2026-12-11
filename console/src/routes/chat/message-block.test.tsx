import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatArtifact, ChatMessage } from '../../api/chat-types';
import css from './chat-page.module.css';
import type { ChatUiMessage } from './chat-ui-message';
import { MessageBlock } from './message-block';

const fetchArtifactBlobMock =
  vi.fn<(token: string, artifactPath: string) => Promise<Blob>>();
const fetchAgentAvatarBlobMock =
  vi.fn<(token: string, imageUrl: string) => Promise<Blob>>();
const fetchA2ADeliveryStatusMock = vi.fn();
const renderMarkdownMock =
  vi.fn<(content: string, options?: { highlight?: boolean }) => string>();

vi.mock('../../api/chat', () => ({
  fetchAgentAvatarBlob: (token: string, imageUrl: string) =>
    fetchAgentAvatarBlobMock(token, imageUrl),
  fetchArtifactBlob: (token: string, artifactPath: string) =>
    fetchArtifactBlobMock(token, artifactPath),
  fetchMediaCapabilities: vi.fn(async () => ({
    dictation: false,
    readAloud: false,
  })),
}));

vi.mock('../../api/client', () => ({
  fetchA2ADeliveryStatus: (token: string, messageId: string) =>
    fetchA2ADeliveryStatusMock(token, messageId),
}));

vi.mock('./mcp-app-view', () => ({
  McpAppView: (props: {
    artifact: ChatArtifact;
    onMessage?: (text: string) => boolean;
  }) => (
    <button
      type="button"
      data-view={props.artifact.path}
      onClick={() => props.onMessage?.('Book the 9 am train')}
    >
      view
    </button>
  ),
}));

vi.mock('../../lib/markdown', () => ({
  renderMarkdown: (content: string, options?: { highlight?: boolean }) =>
    renderMarkdownMock(content, options),
}));

function makeMessage(
  artifacts: ChatArtifact[],
  overrides?: Partial<ChatMessage>,
): ChatMessage {
  return {
    id: 'message-1',
    role: 'assistant',
    content: 'Artifact output',
    sessionId: 'session-a',
    artifacts,
    replayRequest: null,
    ...overrides,
  };
}

describe('MessageBlock artifacts', () => {
  beforeEach(() => {
    fetchAgentAvatarBlobMock.mockReset();
    fetchArtifactBlobMock.mockReset();
    renderMarkdownMock.mockReset();
    renderMarkdownMock.mockImplementation((content) => `<p>${content}</p>`);
    vi.stubGlobal('fetch', vi.fn());
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:artifact'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens the diagnostic separately from the routine notice', () => {
    const diagnostic = 'Service returned 503.';
    render(
      <MessageBlock
        message={makeMessage([], {
          content: 'Your routine couldn’t finish.',
          errorDetails: diagnostic,
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );
    const summary = screen.getByText('Details');
    const details = screen.getByText(diagnostic).closest('details');
    expect(details?.open).toBe(false);
    fireEvent.click(summary);
    expect(details?.open).toBe(true);
  });

  it('renders multiline user message bubbles with newline-preserving styling', () => {
    const content = 'first line\nsecond line\nthird line';
    render(
      <MessageBlock
        message={makeMessage([], { role: 'user', content })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    const bubble = screen.getByText(
      (_text, element) => element?.textContent === content,
    );
    expect(bubble.textContent).toBe(content);
    expect(bubble.classList.contains(css.bubbleUser)).toBe(true);
  });

  it('renders streaming draft assistant text without bubble chrome', () => {
    const draft: ChatUiMessage = {
      id: 'draft-1',
      role: 'draft',
      content: 'Got the weather. Sending the email now.',
      sessionId: 'session-a',
      artifacts: [],
      replayRequest: null,
    };

    render(
      <MessageBlock
        message={draft}
        token="test-token"
        isStreaming={true}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    const text = screen.getByText('Got the weather. Sending the email now.');
    expect(text.closest(`.${css.traceDraftInterim}`)).not.toBeNull();
    expect(text.closest(`.${css.bubbleAssistant}`)).toBeNull();
    expect(screen.queryByText('Assistant')).toBeNull();
  });

  it('links a leading user skill slash command to the skill detail page', () => {
    const content = '/blink List my Blink cameras and summarize events';
    render(
      <MessageBlock
        message={makeMessage([], { role: 'user', content })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
        skillInvocationTargets={new Map([['blink', 'blink']])}
      />,
    );

    const link = screen.getByRole('link', { name: '/blink' });
    const bubble = screen.getByText(
      (_text, element) => element?.textContent === content,
    );

    expect(link.getAttribute('href')).toBe('/admin/skills/blink');
    expect(bubble.classList.contains(css.bubbleUser)).toBe(true);
  });

  it('does not link a leading regular slash command to a skill page', () => {
    const content = '/agent create bob1 --model gpt-5';
    render(
      <MessageBlock
        message={makeMessage([], { role: 'user', content })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
        skillInvocationTargets={new Map([['blink', 'blink']])}
      />,
    );

    const bubble = screen.getByText(
      (_text, element) => element?.textContent === content,
    );

    expect(screen.queryByRole('link', { name: '/agent' })).toBeNull();
    expect(bubble.classList.contains(css.bubbleUser)).toBe(true);
  });

  it('renders a leading user agent mention as a pill with its avatar', async () => {
    fetchAgentAvatarBlobMock.mockResolvedValue(
      new Blob(['avatar'], { type: 'image/png' }),
    );

    render(
      <MessageBlock
        message={makeMessage([], {
          role: 'user',
          content: '@research summarize this',
          addressedAgentPresentation: {
            agentId: 'research',
            displayName: 'Research Agent',
            imageUrl: '/api/agent-avatar?agentId=research',
          },
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    const mention = screen.getByText('@research');
    const pill = mention.closest(`.${css.userAgentMentionPill}`);
    const bubble = screen.getByText(
      (_text, element) => element?.textContent === '@research summarize this',
    );

    expect(pill).not.toBeNull();
    await waitFor(() =>
      expect(pill?.querySelector('img')?.getAttribute('src')).toBe(
        'blob:artifact',
      ),
    );
    expect(fetchAgentAvatarBlobMock).toHaveBeenCalledWith(
      'test-token',
      '/api/agent-avatar?agentId=research',
    );
    expect(bubble.classList.contains(css.bubbleUser)).toBe(true);
  });

  it('renders inline user agent mentions as pills with matching avatars', async () => {
    fetchAgentAvatarBlobMock.mockResolvedValue(
      new Blob(['avatar'], { type: 'image/png' }),
    );

    render(
      <MessageBlock
        message={makeMessage([], {
          role: 'user',
          content: 'Sag mal, @stephan wie findest du @Spongebob?',
          addressedAgentPresentation: {
            agentId: 'stephan',
            displayName: 'Stephan Noller',
            imageUrl: '/api/agent-avatar?agentId=stephan',
          },
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    const stephanPill = screen
      .getByText('@stephan')
      .closest(`.${css.userAgentMentionPill}`);
    const spongebobPill = screen
      .getByText('@Spongebob')
      .closest(`.${css.userAgentMentionPill}`);

    expect(stephanPill).not.toBeNull();
    expect(spongebobPill).not.toBeNull();
    await waitFor(() =>
      expect(stephanPill?.querySelector('img')?.getAttribute('src')).toBe(
        'blob:artifact',
      ),
    );
    expect(spongebobPill?.querySelector('img')).toBeNull();
    expect(fetchAgentAvatarBlobMock).toHaveBeenCalledWith(
      'test-token',
      '/api/agent-avatar?agentId=stephan',
    );
  });

  it('renders image previews from blob URLs instead of tokenized artifact URLs', async () => {
    fetchArtifactBlobMock.mockResolvedValue(
      new Blob(['image-bytes'], { type: 'image/png' }),
    );

    const { container } = render(
      <MessageBlock
        message={makeMessage([
          {
            path: '/tmp/image.png',
            filename: 'image.png',
            mimeType: 'image/png',
          },
        ])}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    const preview = await screen.findByAltText('image.png');
    expect(preview.getAttribute('src')).toBe('blob:artifact');
    expect(fetchArtifactBlobMock).toHaveBeenCalledWith(
      'test-token',
      '/tmp/image.png',
    );
    expect(
      container.querySelector('[src*="token="], [href*="token="]'),
    ).toBeNull();
  });

  it('downloads the attached artifact when its local link in the reply is clicked', async () => {
    fetchArtifactBlobMock.mockResolvedValue(
      new Blob(['# list'], { type: 'text/markdown' }),
    );
    renderMarkdownMock.mockImplementation(
      (content) =>
        `<p>${content.replace(/\[([^\]]+)]\(([^)]+)\)/g, '<a href="$2">$1</a>')}</p>`,
    );
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    render(
      <MessageBlock
        message={makeMessage(
          [
            {
              path: '/ws/list.md',
              filename: 'list.md',
              mimeType: 'text/markdown',
            },
          ],
          { content: 'Hier ist die [Liste](sandbox:/ws/list.md).' },
        )}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    const link = screen.getByText('Liste');
    expect(link.getAttribute('href')).toBe('#artifact-0');
    fireEvent.click(link);

    await waitFor(() => expect(clickSpy).toHaveBeenCalled());
    expect(fetchArtifactBlobMock).toHaveBeenCalledWith(
      'test-token',
      '/ws/list.md',
    );
    const saved = clickSpy.mock.contexts[0] as HTMLAnchorElement;
    expect(saved.download).toBe('list.md');
    clickSpy.mockRestore();
  });

  it('draws an MCP App artifact as its view, never as a file to download', () => {
    const onViewMessage = vi.fn(() => true);
    render(
      <MessageBlock
        message={makeMessage([
          {
            path: '/workspace/mcp-apps/show-forecast-1a2b3c4d.json',
            filename: 'show-forecast.json',
            mimeType: 'application/vnd.hybridai.mcp-app+json',
          },
        ])}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
        onViewMessage={onViewMessage}
      />,
    );

    const view = screen.getByText('view');
    fireEvent.click(view);

    expect(view.dataset.view).toBe(
      '/workspace/mcp-apps/show-forecast-1a2b3c4d.json',
    );
    expect(screen.queryByText('show-forecast.json')).toBeNull();
    expect(fetchArtifactBlobMock).not.toHaveBeenCalled();
    expect(onViewMessage).toHaveBeenCalledWith('Book the 9 am train');
  });

  it('renders artifact-only assistant turns without an empty text bubble', async () => {
    fetchArtifactBlobMock.mockResolvedValue(
      new Blob(['image-bytes'], { type: 'image/png' }),
    );

    const { container } = render(
      <MessageBlock
        message={makeMessage(
          [
            {
              path: '/tmp/hybridclaw_io.png',
              filename: 'hybridclaw_io.png',
              mimeType: 'image/png',
            },
          ],
          { content: '' },
        )}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(container.querySelector('p')).toBeNull();
    expect(await screen.findByAltText('hybridclaw_io.png')).toBeTruthy();
  });

  it('preserves SVG preview mime type when artifact downloads are forced attachments', async () => {
    fetchArtifactBlobMock.mockResolvedValue(
      new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], {
        type: 'application/octet-stream',
      }),
    );

    render(
      <MessageBlock
        message={makeMessage([
          {
            path: '/tmp/diagram.svg',
            filename: 'diagram.svg',
            mimeType: 'image/svg+xml',
          },
        ])}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    const preview = await screen.findByAltText('diagram.svg');
    expect(preview.getAttribute('src')).toBe('blob:artifact');
    const [previewBlob] = vi.mocked(URL.createObjectURL).mock.calls[0] ?? [];
    expect(previewBlob).toBeInstanceOf(Blob);
    expect((previewBlob as Blob).type).toBe('image/svg+xml');
  });

  it('opens authenticated PDF previews in a separate tab', async () => {
    fetchArtifactBlobMock.mockResolvedValue(
      new Blob(['pdf-bytes'], { type: 'application/pdf' }),
    );

    const { container } = render(
      <MessageBlock
        message={makeMessage([
          {
            path: '/tmp/report.pdf',
            filename: 'report.pdf',
            mimeType: 'application/pdf',
          },
        ])}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    const preview = await screen.findByRole('link', {
      name: 'Preview report.pdf',
    });
    expect(preview.getAttribute('href')).toBe('blob:artifact');
    expect(preview.getAttribute('target')).toBe('_blank');
    expect(preview.getAttribute('rel')).toContain('noopener');
    expect(fetchArtifactBlobMock).toHaveBeenCalledWith(
      'test-token',
      '/tmp/report.pdf',
    );
    expect(
      container.querySelector('[src*="token="], [href*="token="]'),
    ).toBeNull();
  });

  it('pins filename-detected PDF previews to application/pdf', async () => {
    fetchArtifactBlobMock.mockResolvedValue(
      new Blob(['<script>alert(1)</script>'], { type: 'text/html' }),
    );

    render(
      <MessageBlock
        message={makeMessage([
          {
            path: '/tmp/report.pdf',
            filename: 'report.pdf',
          },
        ])}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    await screen.findByRole('link', { name: 'Preview report.pdf' });
    const [previewBlob] = vi.mocked(URL.createObjectURL).mock.calls[0] ?? [];
    expect(previewBlob).toBeInstanceOf(Blob);
    expect((previewBlob as Blob).type).toBe('application/pdf');
  });

  it('renders video previews from authenticated blob URLs', async () => {
    fetchArtifactBlobMock.mockResolvedValue(
      new Blob(['video-bytes'], { type: 'application/octet-stream' }),
    );

    const { container } = render(
      <MessageBlock
        message={makeMessage([
          {
            path: '/tmp/demo.mp4',
            filename: 'demo.mp4',
            mimeType: 'video/mp4',
          },
        ])}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(
        container.querySelector('video[src="blob:artifact"]'),
      ).toBeTruthy();
    });
    const [previewBlob] = vi.mocked(URL.createObjectURL).mock.calls[0] ?? [];
    expect(previewBlob).toBeInstanceOf(Blob);
    expect((previewBlob as Blob).type).toBe('video/mp4');
    expect(fetchArtifactBlobMock).toHaveBeenCalledWith(
      'test-token',
      '/tmp/demo.mp4',
    );
  });

  it('renders assistant avatars through the authenticated blob helper', async () => {
    fetchAgentAvatarBlobMock.mockResolvedValue(
      new Blob(['avatar-bytes'], { type: 'image/jpeg' }),
    );

    const { container } = render(
      <MessageBlock
        message={makeMessage([], {
          assistantPresentation: {
            agentId: 'stephan',
            displayName: 'Stephan',
            imageUrl: '/api/agent-avatar?agentId=stephan',
          },
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(fetchAgentAvatarBlobMock).toHaveBeenCalledWith(
        'test-token',
        '/api/agent-avatar?agentId=stephan',
      ),
    );
    const avatar = container.querySelector('img');
    expect(avatar?.getAttribute('src')).toBe('blob:artifact');
    expect(
      container.querySelector('img[src="/api/agent-avatar?agentId=stephan"]'),
    ).toBeNull();
  });

  it('renders a local thinking placeholder without invoking markdown rendering', () => {
    const thinkingMessage: ChatUiMessage = {
      id: 'thinking-1',
      role: 'thinking',
      content: '',
      sessionId: 'session-a',
    };

    const { container } = render(
      <MessageBlock
        message={thinkingMessage}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(renderMarkdownMock).not.toHaveBeenCalled();
    expect(
      screen.getByRole('status', { name: 'Assistant is thinking' }),
    ).not.toBeNull();
    expect(container.querySelectorAll('span')).toHaveLength(3);
  });

  it('downloads non-preview artifacts through the authenticated blob helper', async () => {
    fetchArtifactBlobMock.mockResolvedValue(
      new Blob(['docx-bytes'], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    );
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    render(
      <MessageBlock
        message={makeMessage([
          {
            path: '/tmp/report.docx',
            filename: 'report.docx',
            mimeType:
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          },
        ])}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Download' }));

    await waitFor(() =>
      expect(fetchArtifactBlobMock).toHaveBeenCalledWith(
        'test-token',
        '/tmp/report.docx',
      ),
    );
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('throttles markdown parsing while an assistant message is streaming', async () => {
    vi.useFakeTimers();

    const { rerender } = render(
      <MessageBlock
        message={makeMessage([], { content: 'A' })}
        token="test-token"
        isStreaming
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(renderMarkdownMock).toHaveBeenCalledTimes(1);
    // While streaming, highlighting is skipped (runs once on completion).
    expect(renderMarkdownMock).toHaveBeenLastCalledWith('A', {
      highlight: false,
    });

    rerender(
      <MessageBlock
        message={makeMessage([], { content: 'AB' })}
        token="test-token"
        isStreaming
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );
    rerender(
      <MessageBlock
        message={makeMessage([], { content: 'ABC' })}
        token="test-token"
        isStreaming
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(renderMarkdownMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });

    expect(renderMarkdownMock).toHaveBeenCalledTimes(2);
    expect(renderMarkdownMock).toHaveBeenLastCalledWith('ABC', {
      highlight: false,
    });

    rerender(
      <MessageBlock
        message={makeMessage([], { content: 'ABCD' })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(renderMarkdownMock).toHaveBeenCalledTimes(3);
    // Streaming finished (isStreaming=false) → full highlight on the final pass.
    expect(renderMarkdownMock).toHaveBeenLastCalledWith('ABCD', {
      highlight: true,
    });
  });

  it('renders accessible response rating controls and clears the selected rating', () => {
    const onRate = vi.fn();
    render(
      <MessageBlock
        message={makeMessage([], {
          messageId: 42,
          responseRating: 'up',
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onRate={onRate}
        ratingBusy={false}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    const up = screen.getByRole('button', {
      name: 'Clear thumbs up rating',
    });
    const down = screen.getByRole('button', {
      name: 'Rate response thumbs down',
    });
    expect(up.getAttribute('aria-pressed')).toBe('true');
    expect(down.getAttribute('aria-pressed')).toBe('false');
    expect(up.getAttribute('data-rating-locked')).toBe('true');
    expect(down.getAttribute('data-rating-locked')).toBe('true');
    expect(up.hasAttribute('disabled')).toBe(false);
    expect(down.hasAttribute('disabled')).toBe(true);
    expect(up.querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
    expect(down.querySelector('svg')?.getAttribute('fill')).toBe('none');

    fireEvent.click(up);
    expect(onRate).toHaveBeenCalledWith(expect.any(Object), null);
  });

  it('disables thumbs up after a thumbs down rating is selected', () => {
    render(
      <MessageBlock
        message={makeMessage([], {
          messageId: 42,
          responseRating: 'down',
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onRate={vi.fn()}
        ratingBusy={false}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(
      screen
        .getByRole('button', { name: 'Rate response thumbs up' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(
      screen
        .getByRole('button', { name: 'Clear thumbs down rating' })
        .hasAttribute('disabled'),
    ).toBe(false);
    expect(
      screen
        .getByRole('button', { name: 'Clear thumbs down rating' })
        .querySelector('svg')
        ?.getAttribute('fill'),
    ).toBe('currentColor');
  });

  it('keeps response rating controls visible but disabled before message persistence', () => {
    render(
      <MessageBlock
        message={makeMessage([], { messageId: null })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onRate={vi.fn()}
        ratingBusy={false}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(
      screen
        .getByRole('button', { name: 'Rate response thumbs up' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(
      screen
        .getByRole('button', { name: 'Rate response thumbs down' })
        .hasAttribute('disabled'),
    ).toBe(true);
  });
});

describe('MessageBlock command vs system output', () => {
  beforeEach(() => {
    renderMarkdownMock.mockReset();
    renderMarkdownMock.mockImplementation((content) => `<p>${content}</p>`);
    fetchAgentAvatarBlobMock.mockReset();
    fetchA2ADeliveryStatusMock.mockReset();
    fetchA2ADeliveryStatusMock.mockResolvedValue({ status: 'unknown' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderRole(role: ChatMessage['role'], content: string) {
    return render(
      <MessageBlock
        message={makeMessage([], { role, content })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );
  }

  it('renders command output as a markdown console block with no assistant label', () => {
    // An assistant reply carries the agent label so it reads as a model turn.
    const assistant = renderRole('assistant', 'A model reply');
    expect(screen.getByText('Assistant')).not.toBeNull();
    assistant.unmount();

    // Command output renders as markdown but has no agent label, so it can't be
    // mistaken for a model reply...
    renderMarkdownMock.mockClear();
    const { container } = renderRole('command', 'Switched model to opus-4-7.');
    expect(screen.queryByText('Assistant')).toBeNull();
    expect(renderMarkdownMock).toHaveBeenCalledWith(
      'Switched model to opus-4-7.',
      { highlight: true },
    );
    expect(screen.getByText('Switched model to opus-4-7.')).not.toBeNull();
    // ...and it carries the distinct terminal-block styling, not the centered
    // system-notice styling.
    expect(container.querySelector('[class*="bubbleCommand"]')).not.toBeNull();
    expect(container.querySelector('[class*="bubbleSystem"]')).toBeNull();
  });

  it('renders a system notice as plain text with the notice styling, not the console block', () => {
    // System messages (e.g. errors) must stay a plain, centered notice — they
    // are not command output, so they are neither markdown-rendered nor given
    // the terminal-block styling.
    renderMarkdownMock.mockClear();
    const { container } = renderRole('system', 'Error: network exploded');

    expect(screen.queryByText('Assistant')).toBeNull();
    expect(renderMarkdownMock).not.toHaveBeenCalled();
    expect(screen.getByText('Error: network exploded')).not.toBeNull();
    expect(container.querySelector('[class*="bubbleSystem"]')).not.toBeNull();
    expect(container.querySelector('[class*="bubbleCommand"]')).toBeNull();
  });

  it('renders A2A delivery output as a compact transient status chip', () => {
    renderMarkdownMock.mockClear();
    const { container } = render(
      <MessageBlock
        message={makeMessage([], {
          role: 'command',
          content: [
            'Queued for delivery to `main@local@inst-i2`.',
            'Message: `a2a-message-1`',
            'Thread: `session-a`',
          ].join('\n'),
          a2aDelivery: {
            messageId: 'a2a-message-1',
            threadId: 'session-a',
            recipientAgentId: 'main@local@inst-i2',
            status: 'pending',
          },
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain('Sending');
    expect(screen.queryByText(/Queued for delivery/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy message' })).toBeNull();
    expect(renderMarkdownMock).not.toHaveBeenCalled();
    expect(
      container.querySelector('[class*="bubbleA2AStatus"]'),
    ).not.toBeNull();
  });

  it('moves a received A2A delivery chip into the waiting state', () => {
    vi.useFakeTimers();
    render(
      <MessageBlock
        message={makeMessage([], {
          role: 'command',
          content: [
            'Delivered to `main@local@inst-i2`.',
            'Message: `a2a-message-1`',
            'Thread: `session-a`',
          ].join('\n'),
          a2aDelivery: {
            messageId: 'a2a-message-1',
            threadId: 'session-a',
            recipientAgentId: 'main@local@inst-i2',
            status: 'delivered',
          },
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain('Received');

    act(() => {
      vi.advanceTimersByTime(1200);
    });

    expect(screen.getByRole('status').textContent).toContain('Waiting');
  });

  it('does not replay delivery states when history refetch remounts a queued A2A card', () => {
    vi.useFakeTimers();
    const deliveredMessage = makeMessage([], {
      role: 'command',
      content: [
        'Delivered to `main@local@inst-i2`.',
        'Message: `a2a-message-stable`',
        'Thread: `session-a`',
      ].join('\n'),
      a2aDelivery: {
        messageId: 'a2a-message-stable',
        threadId: 'session-a',
        recipientAgentId: 'main@local@inst-i2',
        status: 'delivered',
      },
    });
    const queuedHistoryMessage = {
      ...deliveredMessage,
      content: [
        'Queued for delivery to `main@local@inst-i2`.',
        'Message: `a2a-message-stable`',
        'Thread: `session-a`',
      ].join('\n'),
      a2aDelivery: {
        messageId: 'a2a-message-stable',
        threadId: 'session-a',
        recipientAgentId: 'main@local@inst-i2',
        status: 'pending' as const,
      },
    };

    const first = render(
      <MessageBlock
        message={deliveredMessage}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.getByRole('status').textContent).toContain('Waiting');

    first.unmount();
    render(
      <MessageBlock
        message={queuedHistoryMessage}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain('Waiting');
  });
});

describe('MessageBlock code-block copy button', () => {
  beforeEach(() => {
    renderMarkdownMock.mockReset();
    renderMarkdownMock.mockImplementation(
      () =>
        '<pre><code class="hljs language-ts"><span class="hljs-keyword">const</span> x = 1;</code></pre>',
    );
  });

  function messageBlock(message: ChatMessage) {
    return (
      <MessageBlock
        message={message}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />
    );
  }

  function renderAssistant() {
    return render(
      messageBlock(makeMessage([], { role: 'assistant', content: 'code' })),
    );
  }

  it('injects a copy button with a tooltip into each rendered code block', () => {
    const { container } = renderAssistant();
    const button = container.querySelector('pre button[data-copy-btn]');
    expect(button).not.toBeNull();
    expect(button?.getAttribute('title')).toBe('Copy code');
  });

  it('attaches the copy button when the markdown container mounts on a later commit', async () => {
    // Regression for the callback-ref fix: the markdown container is absent on
    // the first commit (a user message has no markdown div) and appears only on
    // a later commit (message becomes assistant markdown). A mount-only
    // useEffect would never attach the observer; the callback ref must.
    const { container, rerender } = render(
      messageBlock(makeMessage([], { role: 'user', content: 'hi there' })),
    );
    expect(container.querySelector('button[data-copy-btn]')).toBeNull();

    rerender(
      messageBlock(makeMessage([], { role: 'assistant', content: 'code' })),
    );

    await waitFor(() =>
      expect(
        container.querySelector('pre button[data-copy-btn]'),
      ).not.toBeNull(),
    );
  });

  it('shows the language label with a code glyph for a fenced code block', () => {
    const { container } = renderAssistant();
    const label = container.querySelector('pre span[class*="codeLangLabel"]');
    expect(label?.textContent).toBe('ts');
    expect(label?.querySelector('svg')).not.toBeNull();
  });

  it('omits the language label when the block has no language', () => {
    renderMarkdownMock.mockImplementation(
      () => '<pre><code class="hljs">plain text</code></pre>',
    );
    const { container } = renderAssistant();
    expect(
      container.querySelector('pre span[class*="codeLangLabel"]'),
    ).toBeNull();
    // …but the copy button is still attached.
    expect(container.querySelector('pre button[data-copy-btn]')).not.toBeNull();
  });

  it('omits the language label for generic plaintext fences', () => {
    renderMarkdownMock.mockImplementation(
      () => '<pre><code class="hljs language-text">just text</code></pre>',
    );
    const { container } = renderAssistant();
    expect(
      container.querySelector('pre span[class*="codeLangLabel"]'),
    ).toBeNull();
  });

  it('re-injects the copy button after React re-commits the markdown subtree', async () => {
    // Regression: the markdown is set via dangerouslySetInnerHTML, so React
    // owns the subtree and re-applies it on later commits, silently wiping any
    // button we appended. A MutationObserver must re-decorate. Simulate that
    // re-commit by replacing the container's innerHTML and assert the button
    // comes back. (A render-effect keyed on the HTML string would NOT recover
    // here, which is the bug this guards against.)
    const { container } = renderAssistant();
    const block = container.querySelector('pre');
    const mdRoot = block?.parentElement;
    expect(mdRoot).not.toBeNull();
    expect(mdRoot?.querySelector('button[data-copy-btn]')).not.toBeNull();

    await act(async () => {
      // React replacing the subtree — pre is recreated without our button.
      (mdRoot as HTMLElement).innerHTML =
        '<pre><code class="hljs language-ts">const y = 2;</code></pre>';
    });

    await waitFor(() =>
      expect(mdRoot?.querySelector('button[data-copy-btn]')).not.toBeNull(),
    );
  });

  it('copies the code text and shows the copied state only on success', async () => {
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      const { container } = renderAssistant();
      const button = container.querySelector(
        'pre button[data-copy-btn]',
      ) as HTMLButtonElement;
      expect(button.getAttribute('aria-label')).toBe('Copy code');

      await act(async () => {
        button.click();
      });

      expect(writeText).toHaveBeenCalledWith('const x = 1;');
      await waitFor(() =>
        expect(button.getAttribute('aria-label')).toBe('Copied'),
      );
      // Tooltip stays in sync with the aria-label.
      expect(button.getAttribute('title')).toBe('Copied');
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator as unknown as object, 'clipboard');
    }
  });

  it('does not show the copied state when the copy fails', async () => {
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValue(new Error('blocked'));
    const originalClip = Object.getOwnPropertyDescriptor(
      navigator,
      'clipboard',
    );
    const originalExec = document.execCommand;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    // Force the execCommand fallback to fail too, so the copy resolves false.
    document.execCommand = vi.fn(() => false) as typeof document.execCommand;
    try {
      const { container } = renderAssistant();
      const button = container.querySelector(
        'pre button[data-copy-btn]',
      ) as HTMLButtonElement;

      await act(async () => {
        button.click();
        // Flush the copyToClipboard chain: writeText reject → catch →
        // execCommand → resolve(false) → .then.
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalled();
      expect(button.getAttribute('aria-label')).toBe('Copy code');
    } finally {
      document.execCommand = originalExec;
      if (originalClip)
        Object.defineProperty(navigator, 'clipboard', originalClip);
      else Reflect.deleteProperty(navigator as unknown as object, 'clipboard');
    }
  });
});

describe('MessageBlock approval presentation', () => {
  beforeEach(() => {
    renderMarkdownMock.mockReset();
    renderMarkdownMock.mockImplementation((content) => `<p>${content}</p>`);
  });

  const announcementText = [
    'Approval needed for: trigger a thumbnail snapshot',
    'Approval ID: approve123',
    'Reply `yes` to approve once.',
  ].join('\n');

  it('keeps prose without structured approval metadata as ordinary text', () => {
    const onApprovalAction = vi.fn();
    render(
      <MessageBlock
        message={makeMessage([], {
          role: 'assistant',
          content: announcementText,
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={onApprovalAction}
        approvalBusy={false}
        approvalState={{ approvalId: 'approve123', status: 'active' }}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(onApprovalAction).not.toHaveBeenCalled();
  });

  it('renders no actions for a resolved (non-active) text approval item', () => {
    render(
      <MessageBlock
        message={makeMessage([], {
          role: 'assistant',
          content: announcementText,
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        approvalState={{
          approvalId: 'approve123',
          status: 'responded',
          respondedAction: 'once',
        }}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('renders no actions for plain assistant text with no approval state', () => {
    render(
      <MessageBlock
        message={makeMessage([], {
          role: 'assistant',
          content: 'Just a normal reply.',
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={vi.fn()}
        approvalBusy={false}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});

it.each(['red', 'yellow'] as const)(
  'renders only a card for a structured %s approval',
  (tier) => {
    const onApprovalAction = vi.fn();
    const { container } = render(
      <MessageBlock
        message={makeMessage([], {
          role: 'approval',
          content:
            'Fallback approval text that must not appear as a second message.',
          pendingApproval: {
            type: 'approval',
            approvalId: 'approval-1',
            approvalTier: tier,
            prompt: 'Review this action.',
          },
        })}
        token="test-token"
        isStreaming={false}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onApprovalAction={onApprovalAction}
        approvalBusy={false}
        approvalState={{ approvalId: 'approval-1', status: 'active' }}
        branchInfo={null}
        onBranchNav={vi.fn()}
      />,
    );
    expect(
      container
        .querySelector('[data-approval-tier]')
        ?.getAttribute('data-approval-tier'),
    ).toBe(tier);
    expect(screen.getAllByText('Confirmation required')).toHaveLength(1);
    expect(
      screen.queryByText(
        'Fallback approval text that must not appear as a second message.',
      ),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(onApprovalAction).toHaveBeenCalledWith('once', 'approval-1');
  },
);
