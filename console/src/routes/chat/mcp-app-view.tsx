/**
 * An MCP App under the reply whose tool call it draws: fetches the call (the
 * reply's app artifact) and the view's document, shows the document in a
 * sandboxed frame, and hosts it (`lib/mcp-app-host.ts`).
 *
 * The frame has an opaque origin and the policy the gateway built for it
 * (`/api/mcp-apps/frame`); the view never sees the console's token.
 */
import type { McpAppArtifact } from '@hybridclaw/shared/mcp-apps';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatArtifact } from '../../api/chat-types';
import {
  fetchMcpAppCall,
  type McpAppDocument,
  mcpAppFrameUrl,
  readMcpAppDocument,
  requestMcpApp,
} from '../../api/mcp-apps';
import { cx } from '../../lib/cx';
import { startMcpAppHost } from '../../lib/mcp-app-host';
import { LATEST_RELEASE_NOTES } from '../../release-notes';
import css from './mcp-app-view.module.css';

// Until the view reports its size, and the tallest it may grow inside a reply
// (agent call, 2026-12-10, pending owner review).
const INITIAL_HEIGHT_PX = 240;
const MAX_HEIGHT_PX = 800;

type ViewState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'ready'; call: McpAppArtifact; document: McpAppDocument };

async function loadView(
  token: string,
  artifactPath: string,
  left: AbortSignal,
): Promise<ViewState> {
  const call = await fetchMcpAppCall(token, artifactPath);
  if (!call || left.aborted) return { status: 'unavailable' };
  const document = readMcpAppDocument(
    await requestMcpApp(
      token,
      call,
      'resources/read',
      { uri: call.resourceUri },
      left,
    ),
  );
  return document
    ? { status: 'ready', call, document }
    : { status: 'unavailable' };
}

export function McpAppView(props: {
  artifact: ChatArtifact;
  token: string;
  /**
   * Text the view wants said in the chat; the user sends it, not the view.
   * False when it is not taken.
   */
  onMessage?: (text: string) => boolean;
}) {
  const { token } = props;
  const artifactPath = props.artifact.path;
  const [state, setState] = useState<ViewState>({ status: 'loading' });
  const [height, setHeight] = useState(INITIAL_HEIGHT_PX);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const onMessageRef = useRef(props.onMessage);
  onMessageRef.current = props.onMessage;

  useEffect(() => {
    // A view that is gone before it is drawn no longer asks its server.
    const left = new AbortController();
    setState({ status: 'loading' });
    (artifactPath
      ? loadView(token, artifactPath, left.signal)
      : Promise.resolve<ViewState>({ status: 'unavailable' })
    ).then(
      (next) => {
        if (!left.signal.aborted) setState(next);
      },
      () => {
        if (!left.signal.aborted) setState({ status: 'unavailable' });
      },
    );
    return () => left.abort();
  }, [artifactPath, token]);

  // A layout effect, so the host listens before the frame can load and speak.
  useLayoutEffect(() => {
    if (state.status !== 'ready') return;
    const { call, document } = state;
    const frame = frameRef.current;
    return startMcpAppHost({
      view: () => frame?.contentWindow ?? null,
      html: document.html,
      call,
      hostInfo: { name: 'HybridClaw', version: LATEST_RELEASE_NOTES.version },
      // The theme the console applied to the page (`applyResolvedTheme`).
      theme: () =>
        window.document.documentElement.dataset.theme === 'dark'
          ? 'dark'
          : 'light',
      maxHeight: MAX_HEIGHT_PX,
      request: (method, params, signal) =>
        requestMcpApp(token, call, method, params, signal),
      onHeight: setHeight,
      onMessage: (text) => onMessageRef.current?.(text) ?? false,
      openLink: (url) => {
        window.open(url, '_blank', 'noopener,noreferrer');
      },
    });
  }, [state, token]);

  if (state.status === 'loading') {
    return (
      <p className={css.note} aria-busy="true">
        Loading view…
      </p>
    );
  }
  if (state.status === 'unavailable') {
    return <p className={css.note}>This view could not be loaded.</p>;
  }
  return (
    <iframe
      ref={frameRef}
      className={cx(css.frame, state.document.prefersBorder && css.bordered)}
      title={`${state.call.tool} view`}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      src={mcpAppFrameUrl(state.document.csp)}
      style={{ height }}
    />
  );
}
