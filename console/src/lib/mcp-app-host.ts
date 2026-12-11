/**
 * Host side of the MCP Apps view protocol (spec 2026-01-26) for one view in a
 * sandboxed frame: its document, the tool call it draws, its requests.
 * No React and no network of its own; the caller passes how to reach the
 * view's server. The view is untrusted: only messages from its own window
 * count, and nothing it sends chooses the server or view a request is for.
 */
import { errorMessage } from '@hybridclaw/shared/errors';
import {
  MCP_APP_CONTEXT_MAX_CHARS,
  type McpAppArtifact,
  type McpAppViewContext,
  mcpAppContextSize,
} from '@hybridclaw/shared/mcp-apps';
import { isRecord } from '@hybridclaw/shared/primitive-values';

const VIEW_PROTOCOL_VERSION = '2026-01-26';
const METHOD_NOT_FOUND = -32601;
const REQUEST_FAILED = -32000;
// A view's script decides how much it asks; these bound what reaches its
// server and the user's message field (agent call, 2026-12-10, pending owner
// review).
const MAX_OPEN_REQUESTS = 4;
const MESSAGE_INTERVAL_MS = 2000;
const MAX_MESSAGE_CHARS = 4000;

export type McpAppDisplayMode = 'inline' | 'fullscreen';

/** What a view reports about its state for the model. */
export type McpAppViewState = Pick<
  McpAppViewContext,
  'text' | 'structuredContent'
>;

export interface McpAppHostOptions {
  /** The frame's window; null while the frame is not in the page. */
  view: () => Window | null;
  html: string;
  call: McpAppArtifact;
  hostInfo: { name: string; version: string };
  theme: () => 'light' | 'dark';
  /** Tallest the frame may grow, in CSS pixels. */
  maxHeight: number;
  /**
   * Passes a request to the view's MCP server and resolves with its result.
   * `signal` aborts when hosting ends.
   */
  request: (
    method: 'tools/call' | 'resources/read',
    params: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>;
  onHeight: (height: number) => void;
  /**
   * Text the view wants said in the chat as the user; false when it is not
   * taken.
   */
  onMessage: (text: string) => boolean;
  /** What the view now reports for the model; null when it reports nothing. */
  onModelContext: (state: McpAppViewState | null) => void;
  /** The view is now shown over the page, or back in its reply. */
  onDisplayMode: (mode: McpAppDisplayMode) => void;
  openLink: (url: string) => void;
}

export interface McpAppHostHandle {
  /** Ends hosting. */
  stop: () => void;
  /** The user's own change of how the view is shown; the view is told. */
  setDisplayMode: (mode: McpAppDisplayMode) => void;
}

class ViewRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function readHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.href
      : null;
  } catch {
    return null;
  }
}

// The spec's prose sends one content block, its SDK types a list of them.
function textBlocks(content: unknown): string[] {
  const blocks = Array.isArray(content) ? content : [content];
  return blocks.flatMap((block) =>
    isRecord(block) && block.type === 'text' && typeof block.text === 'string'
      ? [block.text]
      : [],
  );
}

function readMessageText(content: unknown): string | null {
  const text = textBlocks(content).join('\n').trim();
  return text && text.length <= MAX_MESSAGE_CHARS ? text : null;
}

// Text and structured content only: the model is not handed a view's images.
function readViewState(
  params: Record<string, unknown>,
): McpAppViewState | null {
  const { content, structuredContent } = params;
  const blocks =
    content === undefined ? [] : Array.isArray(content) ? content : [content];
  const texts = textBlocks(blocks);
  if (
    texts.length !== blocks.length ||
    (structuredContent !== undefined && !isRecord(structuredContent))
  ) {
    throw new ViewRequestError(
      REQUEST_FAILED,
      'Only text and structured content are supported',
    );
  }
  const text = texts.join('\n').trim();
  const state: McpAppViewState = {
    ...(text ? { text } : {}),
    ...(structuredContent && Object.keys(structuredContent).length > 0
      ? { structuredContent }
      : {}),
  };
  const size = mcpAppContextSize(state);
  if (size > MCP_APP_CONTEXT_MAX_CHARS) {
    throw new ViewRequestError(REQUEST_FAILED, 'Context too large');
  }
  return size > 0 ? state : null;
}

/** Starts hosting the view. */
export function startMcpAppHost(options: McpAppHostOptions): McpAppHostHandle {
  let documentSent = false;
  let callSent = false;
  let stopped = false;
  let openRequests = 0;
  let lastMessageAt = Number.NEGATIVE_INFINITY;
  let displayMode: McpAppDisplayMode = 'inline';
  const leaving = new AbortController();

  const post = (message: Record<string, unknown>): void => {
    // The view's origin is opaque, so there is no origin to address it by.
    options.view()?.postMessage({ jsonrpc: '2.0', ...message }, '*');
  };

  const request = async (
    method: 'tools/call' | 'resources/read',
    params: Record<string, unknown>,
  ): Promise<unknown> => {
    if (openRequests >= MAX_OPEN_REQUESTS) {
      throw new ViewRequestError(REQUEST_FAILED, 'Too many requests');
    }
    openRequests += 1;
    try {
      return await options.request(method, params, leaving.signal);
    } finally {
      openRequests -= 1;
    }
  };

  const setDisplayMode = (mode: McpAppDisplayMode): void => {
    if (stopped || mode === displayMode) return;
    displayMode = mode;
    options.onDisplayMode(mode);
    // The spec forbids sending the view anything before it reported ready.
    if (callSent) {
      post({
        method: 'ui/notifications/host-context-changed',
        params: { displayMode: mode },
      });
    }
  };

  const answer = async (
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> => {
    switch (method) {
      case 'ui/initialize':
        return {
          protocolVersion: VIEW_PROTOCOL_VERSION,
          hostInfo: options.hostInfo,
          hostCapabilities: {
            openLinks: {},
            serverTools: {},
            serverResources: {},
            logging: {},
            message: { text: {} },
            updateModelContext: { text: {}, structuredContent: {} },
          },
          hostContext: {
            theme: options.theme(),
            displayMode,
            availableDisplayModes: ['inline', 'fullscreen'],
            containerDimensions: { maxHeight: options.maxHeight },
            locale: navigator.language,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            platform: 'web',
          },
        };
      case 'tools/call':
        return request('tools/call', {
          name: params.name,
          arguments: isRecord(params.arguments) ? params.arguments : {},
        });
      case 'resources/read':
        return request('resources/read', { uri: params.uri });
      case 'ui/open-link': {
        const url = readHttpUrl(params.url);
        if (!url) throw new ViewRequestError(REQUEST_FAILED, 'Invalid URL');
        options.openLink(url);
        return {};
      }
      case 'ui/message': {
        const text =
          params.role === 'user' ? readMessageText(params.content) : null;
        if (text === null) {
          throw new ViewRequestError(REQUEST_FAILED, 'Expected a text message');
        }
        // The user's own draft stays, and a view cannot keep rewriting the field.
        if (
          performance.now() - lastMessageAt < MESSAGE_INTERVAL_MS ||
          !options.onMessage(text)
        ) {
          throw new ViewRequestError(
            REQUEST_FAILED,
            'The message field is in use',
          );
        }
        lastMessageAt = performance.now();
        return {};
      }
      case 'ui/update-model-context':
        options.onModelContext(readViewState(params));
        return {};
      case 'ui/request-display-mode':
        // Over the page only on the user's own action: a view does not cover
        // the chat by itself.
        if (
          params.mode === 'inline' ||
          (params.mode === 'fullscreen' && navigator.userActivation?.isActive)
        ) {
          setDisplayMode(params.mode);
        }
        return { mode: displayMode };
      case 'ping':
        return {};
      default:
        throw new ViewRequestError(METHOD_NOT_FOUND, 'Method not found');
    }
  };

  const notified = (method: string, params: Record<string, unknown>): void => {
    if (method === 'ui/notifications/initialized') {
      // The spec forbids sending the view anything before this arrives.
      if (callSent) return;
      callSent = true;
      post({
        method: 'ui/notifications/tool-input',
        params: { arguments: options.call.arguments },
      });
      post({
        method: 'ui/notifications/tool-result',
        params: options.call.result,
      });
      return;
    }
    if (
      method === 'ui/notifications/size-changed' &&
      displayMode === 'inline' &&
      typeof params.height === 'number' &&
      Number.isFinite(params.height)
    ) {
      options.onHeight(
        Math.min(Math.max(Math.ceil(params.height), 0), options.maxHeight),
      );
    }
  };

  const onMessage = (event: MessageEvent): void => {
    const view = options.view();
    if (!view || event.source !== view) return;
    const message: unknown = event.data;
    if (!isRecord(message) || typeof message.method !== 'string') return;
    const params = isRecord(message.params) ? message.params : {};

    if (message.method === 'ui/notifications/sandbox-proxy-ready') {
      // Once: after it the frame is the view, which gains nothing by asking.
      if (documentSent) return;
      documentSent = true;
      post({
        method: 'ui/notifications/sandbox-resource-ready',
        params: { html: options.html },
      });
      return;
    }
    const { id } = message;
    if (id === undefined) {
      notified(message.method, params);
      return;
    }
    if (typeof id !== 'string' && !Number.isFinite(id)) return;
    answer(message.method, params).then(
      (result) => {
        if (!stopped) post({ id, result });
      },
      (error: unknown) => {
        if (stopped) return;
        post({
          id,
          error: {
            code:
              error instanceof ViewRequestError ? error.code : REQUEST_FAILED,
            message: errorMessage(error),
          },
        });
      },
    );
  };

  window.addEventListener('message', onMessage);
  return {
    stop: () => {
      window.removeEventListener('message', onMessage);
      // The view is not told: its frame leaves the page before a message
      // could reach it.
      stopped = true;
      leaving.abort();
    },
    setDisplayMode,
  };
}
