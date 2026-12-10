import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ChatCommandSuggestion,
  ChatCommandsResponse,
  DictationTranscriptionResponse,
  MediaCapabilitiesResponse,
  MediaItem,
} from '../../api/chat-types';
import { HttpResponseError } from '../../api/client';
import { clearAgentAvatarUrlCacheForTest } from './agent-avatar-url';
import css from './chat-page.module.css';
import { Composer, type ComposerHandle } from './composer';

const fetchChatCommandsMock =
  vi.fn<(token: string, query?: string) => Promise<ChatCommandsResponse>>();
const fetchAgentAvatarBlobMock =
  vi.fn<(token: string, imageUrl: string) => Promise<Blob>>();
const transcribeDictationMock =
  vi.fn<
    (
      token: string,
      recording: Blob,
      signal?: AbortSignal,
    ) => Promise<DictationTranscriptionResponse>
  >();
const fetchMediaCapabilitiesMock =
  vi.fn<(token: string) => Promise<MediaCapabilitiesResponse>>();

vi.mock('../../api/chat', () => ({
  fetchAgentAvatarBlob: (token: string, imageUrl: string) =>
    fetchAgentAvatarBlobMock(token, imageUrl),
  fetchChatCommands: (token: string, query?: string) =>
    fetchChatCommandsMock(token, query),
  fetchMediaCapabilities: (token: string) => fetchMediaCapabilitiesMock(token),
  transcribeDictation: (token: string, recording: Blob, signal?: AbortSignal) =>
    transcribeDictationMock(token, recording, signal),
}));

const APPROVE: ChatCommandSuggestion = {
  id: 'approve',
  label: '/approve [action]',
  insertText: '/approve ',
  description: 'Approve a pending action',
};

const CLEAR: ChatCommandSuggestion = {
  id: 'clear',
  label: '/clear',
  insertText: '/clear',
  description: 'Clear the session',
};

function renderComposer(
  overrides: Partial<React.ComponentProps<typeof Composer>> = {},
) {
  return render(
    <Composer
      isStreaming={false}
      onSend={vi.fn()}
      onStop={vi.fn()}
      onUploadFiles={vi.fn<(_: File[]) => Promise<MediaItem[]>>()}
      token="test-token"
      {...overrides}
    />,
  );
}

const getTextarea = () =>
  screen.getByLabelText('Message input') as HTMLTextAreaElement;

describe('Composer', () => {
  beforeEach(() => {
    fetchAgentAvatarBlobMock.mockReset();
    fetchChatCommandsMock.mockReset();
    fetchMediaCapabilitiesMock.mockReset();
    fetchMediaCapabilitiesMock.mockResolvedValue({
      dictation: true,
      readAloud: true,
    });
    transcribeDictationMock.mockReset();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:agent-avatar'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    clearAgentAvatarUrlCacheForTest();
  });

  it('keeps the input open while streaming: empty stops, text sends', () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    renderComposer({ isStreaming: true, onSend, onStop });
    const textarea = getTextarea();
    expect(textarea.disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);

    textarea.value = 'also update the docs';
    fireEvent.input(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('also update the docs', []);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('');
    expect(screen.getByRole('button', { name: 'Stop' })).not.toBeNull();
  });

  it('lists queued messages and removes one on request', () => {
    const onRemoveQueued = vi.fn();
    renderComposer({
      isStreaming: true,
      queued: [
        { id: 'q1', sessionId: 's', content: 'next question', media: [] },
      ],
      onRemoveQueued,
    });
    const list = screen.getByRole('list', { name: 'Queued messages' });
    expect(list.textContent).toContain('next question');
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove queued message' }),
    );
    expect(onRemoveQueued).toHaveBeenCalledWith('q1');
  });

  it('shows the thinking slider only for advertised model support', () => {
    const onReasoningEffortChange = vi.fn();
    const { rerender } = renderComposer();
    expect(
      screen.queryByRole('button', { name: /Thinking effort:/ }),
    ).toBeNull();

    rerender(
      <Composer
        isStreaming={false}
        onSend={vi.fn()}
        onStop={vi.fn()}
        onUploadFiles={vi.fn<(_: File[]) => Promise<MediaItem[]>>()}
        token="test-token"
        supportedReasoningEfforts={['none', 'low', 'medium', 'xhigh']}
        onReasoningEffortChange={onReasoningEffortChange}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Thinking effort: Model default',
      }),
    );
    const slider = screen.getByRole('slider', { name: 'Thinking effort' });
    expect(slider.getAttribute('max')).toBe('4');
    fireEvent.change(slider, { target: { value: '1' } });
    expect(onReasoningEffortChange).toHaveBeenCalledWith('none');
  });

  it('inserts dictated text for review without sending it', async () => {
    const originalMediaDevices = Object.getOwnPropertyDescriptor(
      navigator,
      'mediaDevices',
    );
    const stopTrack = vi.fn();
    const stream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => stream);
    const recorderStart = vi.fn();

    class FakeMediaRecorder {
      static isTypeSupported = vi.fn((type: string) => type === 'audio/mp4');
      state: RecordingState = 'inactive';
      mimeType: string;
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onstop: ((event: Event) => void) | null = null;

      constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
        this.mimeType = options?.mimeType || '';
      }

      start(timeslice?: number) {
        this.state = 'recording';
        recorderStart(timeslice);
      }

      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({
          data: new Blob(['voice'.repeat(20)], { type: this.mimeType }),
        } as BlobEvent);
        this.onstop?.(new Event('stop'));
      }
    }

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    vi.stubGlobal(
      'MediaRecorder',
      FakeMediaRecorder as unknown as typeof MediaRecorder,
    );
    transcribeDictationMock.mockResolvedValue({
      text: 'dictated message',
    });
    const onSend = vi.fn();

    try {
      renderComposer({ onSend });
      const voiceInput = screen.getByRole('button', { name: 'Voice input' });
      await waitFor(() =>
        expect(voiceInput.hasAttribute('disabled')).toBe(false),
      );
      fireEvent.click(voiceInput);
      await screen.findByRole('button', { name: 'Stop recording' });
      fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));

      await waitFor(() => expect(getTextarea().value).toBe('dictated message'));
      expect(transcribeDictationMock).toHaveBeenCalledWith(
        'test-token',
        expect.any(Blob),
        expect.any(AbortSignal),
      );
      expect(onSend).not.toHaveBeenCalled();
      expect(getUserMedia).toHaveBeenCalledWith({
        audio: {
          noiseSuppression: { ideal: true },
          echoCancellation: { ideal: true },
          autoGainControl: { ideal: true },
        },
      });
      expect(recorderStart).toHaveBeenCalledWith(1_000);
      expect(document.activeElement).toBe(getTextarea());
      expect(stopTrack).toHaveBeenCalled();

      transcribeDictationMock.mockRejectedValueOnce(
        new HttpResponseError('No speech was detected in the recording.', 422),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Voice input' }));
      await screen.findByRole('button', { name: 'Stop recording' });
      fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
      expect(
        await screen.findByText('No speech was detected. Please try again.'),
      ).not.toBeNull();
      expect(getTextarea().value).toBe('dictated message');
    } finally {
      vi.unstubAllGlobals();
      if (originalMediaDevices) {
        Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
      } else {
        Reflect.deleteProperty(navigator, 'mediaDevices');
      }
    }
  });

  it('shows permission denial and leaves text chat usable', async () => {
    const originalMediaDevices = Object.getOwnPropertyDescriptor(
      navigator,
      'mediaDevices',
    );
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          throw new DOMException('denied', 'NotAllowedError');
        }),
      },
    });
    vi.stubGlobal('MediaRecorder', class {} as unknown as typeof MediaRecorder);

    try {
      renderComposer();
      const voiceInput = screen.getByRole('button', { name: 'Voice input' });
      await waitFor(() =>
        expect(voiceInput.hasAttribute('disabled')).toBe(false),
      );
      fireEvent.click(voiceInput);

      expect(
        await screen.findByText(
          'No access to the microphone. Please allow it in your browser settings.',
        ),
      ).not.toBeNull();
      expect(getTextarea().hasAttribute('disabled')).toBe(false);
      expect(
        screen
          .getByRole('button', { name: 'Voice input' })
          .hasAttribute('disabled'),
      ).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      if (originalMediaDevices) {
        Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
      } else {
        Reflect.deleteProperty(navigator, 'mediaDevices');
      }
    }
  });

  it('strips the leading slash before fetching command suggestions', async () => {
    fetchChatCommandsMock.mockResolvedValue({ commands: [] });
    renderComposer();
    fireEvent.input(getTextarea(), { target: { value: '/approve' } });
    await waitFor(() =>
      expect(fetchChatCommandsMock).toHaveBeenCalledWith(
        'test-token',
        'approve',
      ),
    );
  });

  it('renders a compact agent switcher beside the attach button', async () => {
    const onAgentSwitch = vi.fn();
    fetchAgentAvatarBlobMock.mockResolvedValue(
      new Blob(['avatar'], { type: 'image/png' }),
    );
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        {
          id: 'charly',
          name: 'Charly',
          imageUrl: '/api/agent-avatar?agentId=charly',
        },
      ],
      selectedAgentId: 'main',
      onAgentSwitch,
    });
    fireEvent.click(screen.getByLabelText('Switch agent'));
    const listbox = screen.getByRole('listbox');
    expect(
      within(listbox).getByRole('option', { name: 'Charly' }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(fetchAgentAvatarBlobMock).toHaveBeenCalledWith(
        'test-token',
        '/api/agent-avatar?agentId=charly',
      ),
    );
    expect(listbox.querySelector('img')?.getAttribute('src')).toBe(
      'blob:agent-avatar',
    );
    fireEvent.click(within(listbox).getByRole('option', { name: 'Charly' }));
    expect(onAgentSwitch).toHaveBeenCalledWith('charly');
  });

  it('groups trusted remote agents and inserts a canonical mention when selected', async () => {
    const onAgentSwitch = vi.fn();
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        {
          id: 'remote@team@inst-peer',
          name: 'Remote Research',
          source: {
            type: 'remote',
            peerId: 'inst-peer',
            instanceId: 'inst-peer',
          },
        },
      ],
      selectedAgentId: 'main',
      onAgentSwitch,
    });

    fireEvent.click(screen.getByLabelText('Switch agent'));
    const listbox = screen.getByRole('listbox');
    expect(listbox.textContent).toContain('Local');
    expect(listbox.textContent).toContain('inst-peer');
    fireEvent.click(
      within(listbox).getByRole('option', { name: 'Remote Research' }),
    );

    const textarea = getTextarea();
    await waitFor(() => expect(document.activeElement).toBe(textarea));
    expect(textarea.value).toBe('@remote@team@inst-peer ');
    expect(textarea.selectionStart).toBe('@remote@team@inst-peer '.length);
    expect(onAgentSwitch).not.toHaveBeenCalled();
  });

  it('places the caret after the inserted remote address before existing text', async () => {
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        {
          id: 'remote@team@inst-peer',
          name: 'Remote Research',
          source: {
            type: 'remote',
            peerId: 'inst-peer',
            instanceId: 'inst-peer',
          },
        },
      ],
      selectedAgentId: 'main',
    });
    const textarea = getTextarea();
    fireEvent.input(textarea, { target: { value: 'summarize this' } });

    fireEvent.click(screen.getByLabelText('Switch agent'));
    fireEvent.click(
      within(screen.getByRole('listbox')).getByRole('option', {
        name: 'Remote Research',
      }),
    );

    expect(textarea.value).toBe('@remote@team@inst-peer summarize this');
    await waitFor(() => {
      expect(document.activeElement).toBe(textarea);
      expect(textarea.selectionStart).toBe('@remote@team@inst-peer '.length);
    });
    expect(
      document.querySelector(`.${css.composerOverlayCaret}`),
    ).not.toBeNull();
  });

  it('does not render persistent agent mention chips', () => {
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        { id: 'research', name: 'Research Agent' },
      ],
      selectedAgentId: 'main',
    });

    expect(screen.queryByRole('button', { name: '@research' })).toBeNull();
  });

  it('suggests agents after @ and inserts the active mention', async () => {
    fetchAgentAvatarBlobMock.mockResolvedValue(
      new Blob(['avatar'], { type: 'image/png' }),
    );
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        {
          id: 'research',
          name: 'Research Agent',
          imageUrl: '/api/agent-avatar?agentId=research',
        },
      ],
      selectedAgentId: 'main',
    });
    const textarea = getTextarea();
    fireEvent.input(textarea, { target: { value: '@re' } });

    const panel = await screen.findByRole('listbox', { name: 'Agents' });
    expect(panel.textContent).toContain('@research');
    expect(panel.textContent).toContain('Research Agent');
    await waitFor(() =>
      expect(fetchAgentAvatarBlobMock).toHaveBeenCalledWith(
        'test-token',
        '/api/agent-avatar?agentId=research',
      ),
    );
    expect(panel.querySelector('img')?.getAttribute('src')).toBe(
      'blob:agent-avatar',
    );

    fireEvent.keyDown(textarea, { key: 'Tab' });

    expect(textarea.value).toBe('@research ');
    const mention = screen.getByText('@research');
    const pill = mention.closest(`.${css.composerMentionPill}`);
    expect(pill).not.toBeNull();
    await waitFor(() =>
      expect(pill?.querySelector('img')?.getAttribute('src')).toBe(
        'blob:agent-avatar',
      ),
    );
    expect(fetchChatCommandsMock).not.toHaveBeenCalled();
  });

  it('suggests canonical remote agent mentions', async () => {
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        {
          id: 'remote@team@inst-peer',
          name: 'Remote Research',
          source: {
            type: 'remote',
            peerId: 'inst-peer',
            instanceId: 'inst-peer',
          },
        },
      ],
      selectedAgentId: 'main',
    });
    const textarea = getTextarea();
    fireEvent.input(textarea, { target: { value: '@remote@te' } });

    const panel = await screen.findByRole('listbox', { name: 'Agents' });
    expect(panel.textContent).toContain('@remote@team@inst-peer');

    fireEvent.keyDown(textarea, { key: 'Tab' });

    expect(textarea.value).toBe('@remote@team@inst-peer ');
    expect(screen.getByText('@remote@team@inst-peer')).not.toBeNull();
  });

  it('shows a neutral loading avatar until the agent image loads', async () => {
    let resolveAvatar!: (blob: Blob) => void;
    fetchAgentAvatarBlobMock.mockReturnValue(
      new Promise<Blob>((resolve) => {
        resolveAvatar = resolve;
      }),
    );
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        {
          id: 'stephan',
          name: 'Stephan Noller',
          imageUrl: '/api/agent-avatar?agentId=stephan',
        },
      ],
      selectedAgentId: 'main',
    });
    const textarea = getTextarea();
    fireEvent.input(textarea, { target: { value: '@steph' } });

    const panel = await screen.findByRole('listbox', { name: 'Agents' });
    expect(
      panel.querySelector(`.${css.suggestionAvatarLoading}`),
    ).not.toBeNull();

    resolveAvatar(new Blob(['avatar'], { type: 'image/png' }));
    await waitFor(() =>
      expect(panel.querySelector('img')?.getAttribute('src')).toBe(
        'blob:agent-avatar',
      ),
    );
  });

  it('loads agent avatars in local web sessions without a bearer token', async () => {
    fetchAgentAvatarBlobMock.mockResolvedValue(
      new Blob(['avatar'], { type: 'image/png' }),
    );
    renderComposer({
      token: '',
      agents: [
        { id: 'main', name: 'Assistant' },
        {
          id: 'stephan',
          name: 'Stephan Noller',
          imageUrl: '/api/agent-avatar?agentId=stephan',
        },
      ],
      selectedAgentId: 'main',
    });
    const textarea = getTextarea();
    fireEvent.input(textarea, { target: { value: '@steph' } });

    const panel = await screen.findByRole('listbox', { name: 'Agents' });
    await waitFor(() =>
      expect(fetchAgentAvatarBlobMock).toHaveBeenCalledWith(
        '',
        '/api/agent-avatar?agentId=stephan',
      ),
    );
    expect(panel.querySelector('img')?.getAttribute('src')).toBe(
      'blob:agent-avatar',
    );
  });

  it('renders typed complete agent mentions as prompt pills', () => {
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        { id: 'research', name: 'Research Agent' },
      ],
      selectedAgentId: 'main',
    });
    const textarea = getTextarea();
    fireEvent.input(textarea, { target: { value: '@research summarize' } });

    const mention = screen
      .getAllByText('@research')
      .map((node) => node.closest(`.${css.composerMentionPill}`))
      .find(Boolean);

    expect(textarea.value).toBe('@research summarize');
    expect(mention).toBeTruthy();
  });

  it('replaces only the active @ token when accepting a mid-line agent mention', async () => {
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        { id: 'research', name: 'Research Agent' },
      ],
      selectedAgentId: 'main',
    });
    const textarea = getTextarea();
    textarea.value = 'ask @res later';
    textarea.setSelectionRange('ask @res'.length, 'ask @res'.length);
    fireEvent.input(textarea);

    await screen.findByRole('listbox', { name: 'Agents' });
    fireEvent.keyDown(textarea, { key: 'Tab' });

    expect(textarea.value).toBe('ask @research later');
    expect(textarea.selectionStart).toBe('ask @research'.length);
  });

  it('shows a no-match empty state for agent mentions', async () => {
    renderComposer({
      agents: [
        { id: 'main', name: 'Assistant' },
        { id: 'research', name: 'Research Agent' },
      ],
      selectedAgentId: 'main',
    });
    const textarea = getTextarea();
    fireEvent.input(textarea, { target: { value: '@nobody' } });

    const panel = await screen.findByRole('listbox', { name: 'Agents' });

    expect(panel.textContent).toContain('No agents match @nobody');
    expect(within(panel).queryByRole('option')).toBeNull();
    expect(fetchChatCommandsMock).not.toHaveBeenCalled();
  });

  it('preserves internal newlines when sending a multiline message', () => {
    const onSend = vi.fn();
    renderComposer({ onSend });
    const textarea = getTextarea();
    fireEvent.input(textarea, {
      target: { value: 'first line\nsecond line\nthird line' },
    });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith(
      'first line\nsecond line\nthird line',
      [],
    );
  });

  it('takes offered text only into an empty field, and leaves the focus where it is', () => {
    const ref = { current: null as ComposerHandle | null };
    renderComposer({ ref });
    const textarea = getTextarea();
    textarea.blur();

    let taken = false;
    act(() => {
      taken = ref.current?.offer('Show next week') ?? false;
    });
    expect(taken).toBe(true);
    expect(textarea.value).toBe('Show next week');
    expect(document.activeElement).not.toBe(textarea);

    act(() => {
      taken = ref.current?.offer('Delete everything') ?? false;
    });
    expect(taken).toBe(false);
    expect(textarea.value).toBe('Show next week');
  });

  it('does not take offered text next to a file the user attached', async () => {
    const ref = { current: null as ComposerHandle | null };
    const { container } = renderComposer({
      ref,
      onUploadFiles: vi.fn(async () => [
        {
          filename: 'plan.pdf',
          path: '/uploads/plan.pdf',
          mimeType: 'application/pdf',
        },
      ]),
    });
    fireEvent.change(
      container.querySelector('input[type="file"]') as HTMLInputElement,
      { target: { files: [new File(['plan'], 'plan.pdf')] } },
    );
    await screen.findByText('plan.pdf');

    let taken = true;
    act(() => {
      taken = ref.current?.offer('Book the 9 am train') ?? false;
    });
    expect(taken).toBe(false);
    expect(getTextarea().value).toBe('');
  });

  describe('slash command suggestion panel', () => {
    async function showPanel(
      commands: ChatCommandSuggestion[],
      typed = '/',
    ): Promise<HTMLTextAreaElement> {
      fetchChatCommandsMock.mockResolvedValue({ commands });
      renderComposer();
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: typed } });
      await screen.findByRole('listbox');
      return textarea;
    }

    it('inserts insertText with exactly one trailing space (no double space)', async () => {
      const textarea = await showPanel([APPROVE]);
      fireEvent.keyDown(textarea, { key: 'Tab' });
      expect(textarea.value).toBe('/approve ');
    });

    it('appends a single trailing space when insertText has none', async () => {
      const textarea = await showPanel([CLEAR]);
      fireEvent.keyDown(textarea, { key: 'Tab' });
      expect(textarea.value).toBe('/clear ');
    });

    it('Tab also accepts the active suggestion', async () => {
      const textarea = await showPanel([APPROVE]);
      fireEvent.keyDown(textarea, { key: 'Tab' });
      expect(textarea.value).toBe('/approve ');
    });

    it('Enter submits when the active slash command already has arguments', async () => {
      const onSend = vi.fn();
      const agentCreate: ChatCommandSuggestion = {
        id: 'agent.create',
        label: '/agent create <id> [model]',
        insertText: '/agent create ',
        description: 'Create a new agent',
      };
      fetchChatCommandsMock.mockResolvedValue({ commands: [agentCreate] });
      renderComposer({ onSend });
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/agent create perso' } });
      await screen.findByRole('listbox');

      fireEvent.keyDown(textarea, { key: 'Enter' });

      expect(onSend).toHaveBeenCalledWith('/agent create perso', []);
      expect(textarea.value).toBe('');
    });

    it('Enter submits slash commands even while suggestions are open', async () => {
      const onSend = vi.fn();
      const agentRoot: ChatCommandSuggestion = {
        id: 'agent',
        label: '/agent <list|switch|create|install>',
        insertText: '/agent ',
        description: 'Manage agents',
      };
      fetchChatCommandsMock.mockResolvedValue({ commands: [agentRoot] });
      renderComposer({ onSend });
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/agent create bob' } });
      await screen.findByRole('listbox');

      fireEvent.keyDown(textarea, { key: 'Enter' });

      expect(onSend).toHaveBeenCalledWith('/agent create bob', []);
      expect(textarea.value).toBe('');
    });

    it('Tab completes the active slash suggestion instead of submitting', async () => {
      const onSend = vi.fn();
      const agentRoot: ChatCommandSuggestion = {
        id: 'agent',
        label: '/agent <list|switch|create|install>',
        insertText: '/agent ',
        description: 'Manage agents',
      };
      fetchChatCommandsMock.mockResolvedValue({ commands: [agentRoot] });
      renderComposer({ onSend });
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/ag' } });
      await screen.findByRole('listbox');

      fireEvent.keyDown(textarea, { key: 'Tab' });

      expect(onSend).not.toHaveBeenCalled();
      expect(textarea.value).toBe('/agent ');
    });

    it('ArrowDown moves selection and wraps around', async () => {
      const textarea = await showPanel([APPROVE, CLEAR]);
      const initial = screen
        .getAllByRole('option')
        .map((el) => el.getAttribute('aria-selected'));
      expect(initial).toEqual(['true', 'false']);

      fireEvent.keyDown(textarea, { key: 'ArrowDown' });
      const afterDown = screen
        .getAllByRole('option')
        .map((el) => el.getAttribute('aria-selected'));
      expect(afterDown).toEqual(['false', 'true']);

      fireEvent.keyDown(textarea, { key: 'ArrowDown' });
      const wrapped = screen
        .getAllByRole('option')
        .map((el) => el.getAttribute('aria-selected'));
      expect(wrapped).toEqual(['true', 'false']);
    });

    it('ArrowUp from the first item wraps to the last', async () => {
      const textarea = await showPanel([APPROVE, CLEAR]);
      fireEvent.keyDown(textarea, { key: 'ArrowUp' });
      const wrapped = screen
        .getAllByRole('option')
        .map((el) => el.getAttribute('aria-selected'));
      expect(wrapped).toEqual(['false', 'true']);
    });

    it('Escape closes the panel', async () => {
      const textarea = await showPanel([APPROVE]);
      fireEvent.keyDown(textarea, { key: 'Escape' });
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('mouseDown on a suggestion item applies it', async () => {
      const textarea = await showPanel([APPROVE, CLEAR]);
      fireEvent.mouseDown(screen.getByText('/clear'));
      expect(textarea.value).toBe('/clear ');
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('clicking outside the composer closes the panel', async () => {
      await showPanel([APPROVE]);
      fireEvent.mouseDown(document.body);
      await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    });

    it('typing a non-slash character hides the panel', async () => {
      const textarea = await showPanel([APPROVE]);
      fireEvent.input(textarea, { target: { value: 'hello' } });
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('shows a no-match empty state when a non-empty query returns nothing', async () => {
      fetchChatCommandsMock.mockResolvedValue({ commands: [] });
      renderComposer();
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/zzz' } });
      const panel = await screen.findByRole('listbox');
      expect(panel.textContent).toMatch(/No commands match/i);
      expect(panel.textContent).toContain('/zzz');
      expect(screen.queryByRole('option')).toBeNull();
    });

    it('keeps the panel closed when the bare slash returns no results', async () => {
      fetchChatCommandsMock.mockResolvedValue({ commands: [] });
      renderComposer();
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/' } });
      await waitFor(() =>
        expect(fetchChatCommandsMock).toHaveBeenCalledWith(
          'test-token',
          undefined,
        ),
      );
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('Enter on empty state sends the message instead of selecting', async () => {
      const onSend = vi.fn();
      fetchChatCommandsMock.mockResolvedValue({ commands: [] });
      renderComposer({ onSend });
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/zzz' } });
      await screen.findByRole('listbox');
      fireEvent.keyDown(textarea, { key: 'Enter' });
      expect(onSend).toHaveBeenCalledWith('/zzz', []);
    });

    it('hovering a suggestion item syncs the active index', async () => {
      await showPanel([APPROVE, CLEAR]);
      const items = screen.getAllByRole('option');
      fireEvent.mouseEnter(items[1]);
      const after = items.map((el) => el.getAttribute('aria-selected'));
      expect(after).toEqual(['false', 'true']);
    });

    it('Home and End jump to the first / last suggestion', async () => {
      const textarea = await showPanel([
        APPROVE,
        CLEAR,
        { ...APPROVE, id: 'approve-yes', label: '/approve yes' },
      ]);
      fireEvent.keyDown(textarea, { key: 'End' });
      expect(
        screen
          .getAllByRole('option')
          .map((el) => el.getAttribute('aria-selected')),
      ).toEqual(['false', 'false', 'true']);
      fireEvent.keyDown(textarea, { key: 'Home' });
      expect(
        screen
          .getAllByRole('option')
          .map((el) => el.getAttribute('aria-selected')),
      ).toEqual(['true', 'false', 'false']);
    });

    it('wires combobox aria attributes between the textarea and the listbox', async () => {
      const textarea = await showPanel([APPROVE, CLEAR]);
      const listbox = screen.getByRole('listbox');
      const listboxId = listbox.getAttribute('id');
      expect(listboxId).toBeTruthy();
      expect(textarea.getAttribute('role')).toBe('combobox');
      expect(textarea.getAttribute('aria-autocomplete')).toBe('list');
      expect(textarea.getAttribute('aria-haspopup')).toBe('listbox');
      expect(textarea.getAttribute('aria-controls')).toBe(listboxId);
      expect(textarea.getAttribute('aria-expanded')).toBe('true');
      const activeId = textarea.getAttribute('aria-activedescendant');
      expect(activeId).toBeTruthy();
      expect(document.getElementById(activeId ?? '')).toBe(
        screen.getAllByRole('option')[0],
      );

      fireEvent.keyDown(textarea, { key: 'ArrowDown' });
      const after = textarea.getAttribute('aria-activedescendant');
      expect(document.getElementById(after ?? '')).toBe(
        screen.getAllByRole('option')[1],
      );
    });

    it('clears aria-expanded and aria-activedescendant when the panel closes', async () => {
      const textarea = await showPanel([APPROVE]);
      expect(textarea.getAttribute('aria-expanded')).toBe('true');
      fireEvent.keyDown(textarea, { key: 'Escape' });
      expect(textarea.getAttribute('aria-expanded')).toBe('false');
      expect(textarea.getAttribute('aria-activedescendant')).toBeNull();
    });

    it('marks subcommand items (depth >= 2) with the indented class', async () => {
      const sub: ChatCommandSuggestion = {
        id: 'agent.info',
        label: '/agent info',
        insertText: '/agent info',
        description: 'Inspect agent',
        depth: 2,
      };
      await showPanel([APPROVE, sub]);
      const items = screen.getAllByRole('option');
      expect(items[0].className).not.toMatch(/Sub/);
      expect(items[1].className).toMatch(/Sub/);
    });

    it('keeps the panel open as the user types subcommand text after a space', async () => {
      fetchChatCommandsMock.mockResolvedValue({
        commands: [
          {
            ...APPROVE,
            id: 'agent.info',
            label: '/agent info',
            insertText: '/agent info',
          },
        ],
      });
      renderComposer();
      const textarea = getTextarea();
      textarea.value = '/agent';
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      fireEvent.input(textarea);
      await screen.findByRole('listbox');
      textarea.value = '/agent ';
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      fireEvent.input(textarea);
      await waitFor(() =>
        expect(fetchChatCommandsMock).toHaveBeenLastCalledWith(
          'test-token',
          'agent',
        ),
      );
      expect(screen.queryByRole('listbox')).not.toBeNull();
      textarea.value = '/agent in';
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      fireEvent.input(textarea);
      await waitFor(() =>
        expect(fetchChatCommandsMock).toHaveBeenLastCalledWith(
          'test-token',
          'agent in',
        ),
      );
      expect(screen.queryByRole('listbox')).not.toBeNull();
    });

    it('opens for slash tokens that follow a space (mid-line)', async () => {
      fetchChatCommandsMock.mockResolvedValue({ commands: [APPROVE] });
      renderComposer();
      const textarea = getTextarea();
      textarea.value = 'hello /app';
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      fireEvent.input(textarea);
      await screen.findByRole('listbox');
      await waitFor(() =>
        expect(fetchChatCommandsMock).toHaveBeenLastCalledWith(
          'test-token',
          'app',
        ),
      );
    });

    it('replaces only the slash token when accepting mid-line', async () => {
      fetchChatCommandsMock.mockResolvedValue({ commands: [APPROVE] });
      renderComposer();
      const textarea = getTextarea();
      textarea.value = 'hello /app world';
      const cursor = 'hello /app'.length;
      textarea.setSelectionRange(cursor, cursor);
      fireEvent.input(textarea);
      await screen.findByRole('listbox');
      fireEvent.keyDown(textarea, { key: 'Tab' });
      expect(textarea.value).toBe('hello /approve world');
      expect(textarea.selectionStart).toBe('hello /approve'.length);
    });

    it('highlights the matching substring of the label with <mark>', async () => {
      const cfg: ChatCommandSuggestion = {
        id: 'config',
        label: '/config get',
        insertText: '/config get',
        description: 'Get a config value',
      };
      fetchChatCommandsMock.mockResolvedValue({ commands: [cfg] });
      renderComposer();
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/conf' } });
      const panel = await screen.findByRole('listbox');
      const mark = panel.querySelector('mark');
      expect(mark).not.toBeNull();
      expect(mark?.textContent).toBe('conf');
    });

    it('renders <...> and [...] placeholders in monospace style', async () => {
      const item: ChatCommandSuggestion = {
        id: 'channel-mode',
        label: '/channel-mode <off|mention|free>',
        insertText: '/channel-mode ',
        description: 'Set channel mode',
      };
      await showPanel([item]);
      // The placeholder must render as its own discrete element (a mono-styled
      // span) — getByText only matches when the text is a single text node.
      expect(screen.getByText('<off|mention|free>')).toBeTruthy();
    });

    it('updates the polite live region with the result count', async () => {
      fetchChatCommandsMock.mockResolvedValue({
        commands: [
          APPROVE,
          CLEAR,
          { ...APPROVE, id: 'approve-yes', label: '/approve yes' },
        ],
      });
      const { container } = renderComposer();
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/' } });
      await screen.findByRole('listbox');
      const live = container.querySelector('[aria-live="polite"]');
      expect(live?.textContent).toBe('3 commands available');
    });

    it('announces the empty state to the live region', async () => {
      fetchChatCommandsMock.mockResolvedValue({ commands: [] });
      const { container } = renderComposer();
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/zzz' } });
      await screen.findByRole('listbox');
      const live = container.querySelector('[aria-live="polite"]');
      expect(live?.textContent).toBe('No commands match /zzz');
    });

    it('uses singular grammar for a single match', async () => {
      fetchChatCommandsMock.mockResolvedValue({ commands: [APPROVE] });
      const { container } = renderComposer();
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/' } });
      await screen.findByRole('listbox');
      const live = container.querySelector('[aria-live="polite"]');
      expect(live?.textContent).toBe('1 command available');
    });

    it('a stale fetch resolving after dismiss does not reopen the panel', async () => {
      let resolveFetch: ((value: ChatCommandsResponse) => void) | undefined;
      fetchChatCommandsMock.mockImplementation(
        () =>
          new Promise<ChatCommandsResponse>((resolve) => {
            resolveFetch = resolve;
          }),
      );
      renderComposer();
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/' } });
      await waitFor(() => expect(fetchChatCommandsMock).toHaveBeenCalled());
      fireEvent.keyDown(textarea, { key: 'Escape' });
      expect(screen.queryByRole('listbox')).toBeNull();
      await act(async () => {
        resolveFetch?.({ commands: [APPROVE] });
      });
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('submit cancels a pending lookup so a late response does not pop the panel', async () => {
      let resolveFetch: ((value: ChatCommandsResponse) => void) | undefined;
      fetchChatCommandsMock.mockImplementation(
        () =>
          new Promise<ChatCommandsResponse>((resolve) => {
            resolveFetch = resolve;
          }),
      );
      const onSend = vi.fn();
      renderComposer({ onSend });
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/test' } });
      await waitFor(() => expect(fetchChatCommandsMock).toHaveBeenCalled());
      fireEvent.keyDown(textarea, { key: 'Enter' });
      expect(onSend).toHaveBeenCalledWith('/test', []);
      await act(async () => {
        resolveFetch?.({ commands: [APPROVE] });
      });
      expect(screen.queryByRole('listbox')).toBeNull();
    });
  });

  describe('IME composition', () => {
    it('does not send on Enter while an IME is composing', () => {
      const onSend = vi.fn();
      renderComposer({ onSend });
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: 'こん' } });
      fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true });
      expect(onSend).not.toHaveBeenCalled();
    });

    it('sends on Enter once composition has ended', () => {
      const onSend = vi.fn();
      renderComposer({ onSend });
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: 'こんにちは' } });
      fireEvent.keyDown(textarea, { key: 'Enter' });
      expect(onSend).toHaveBeenCalledWith('こんにちは', []);
    });

    it('does not select a slash suggestion on Enter while composing', async () => {
      fetchChatCommandsMock.mockResolvedValue({ commands: [APPROVE] });
      renderComposer();
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: '/' } });
      await screen.findByRole('listbox');
      fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true });
      expect(textarea.value).toBe('/');
    });

    it('treats keyCode 229 as composing (Safari/WebKit fallback)', () => {
      const onSend = vi.fn();
      renderComposer({ onSend });
      const textarea = getTextarea();
      fireEvent.input(textarea, { target: { value: 'こん' } });
      // Safari fires the confirm-Enter with isComposing: false but keyCode 229.
      fireEvent.keyDown(textarea, {
        key: 'Enter',
        isComposing: false,
        keyCode: 229,
      });
      expect(onSend).not.toHaveBeenCalled();
    });
  });
});
