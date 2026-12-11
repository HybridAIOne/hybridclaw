import type { ReasoningEffort } from '@hybridclaw/contracts/reasoning-effort';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { structuredReply } from '../../../../src/gateway/structured-reply';
import { executeCommand, steerChat } from '../../api/chat';
import type {
  AssistantPresentation,
  ChatMessage,
  ChatStreamApproval,
  ChatStreamResult,
  ChatStreamToolEvent,
  MediaItem,
} from '../../api/chat-types';
import { buildApprovalSummary, nextMsgId } from '../../lib/chat-helpers';
import { requestChatStream } from '../../lib/chat-stream';
import { getErrorMessage } from '../../lib/error-message';
import { currentMcpAppContexts } from '../../lib/mcp-app-contexts';
import {
  type ChatHistoryUiData,
  chatHistoryQueryKey,
} from './chat-history-query';
import type {
  ChatUiMessage,
  ThinkingChatMessage,
  TraceChatMessage,
  TraceStep,
  TraceToolStep,
} from './chat-ui-message';

const A2A_REPLY_HISTORY_REFRESH_DELAYS_MS = [
  2000, 5000, 8000, 12_000, 16_000, 20_000, 24_000, 30_000, 45_000, 60_000,
];

interface ActiveRequest {
  controller: AbortController;
  sessionId: string;
  // Steering notes are shown above these: the dots or the reply so far.
  thinkingId: string;
  streamId: string;
  messageRole: ChatMessage['role'];
  assistantText: string;
  lastRenderedText: string;
  pendingApproval: ChatStreamApproval | null;
  // Mutable working copy of the run's activity trace; copied into the cached
  // trace message on each render so React sees fresh identities.
  trace: TraceStep[];
  traceVersion: number;
  lastRenderedTraceVersion: number;
  renderFrame: number;
  stopping: boolean;
  routingTrace?: ChatMessage['routingTrace'];
}

interface UseChatStreamOptions {
  token: string;
  userId: string;
  getSessionId: () => string;
  setError: (err: string) => void;
  refreshRecent: () => void;
  onSessionIdCorrection: (serverSessionId: string) => void;
  onModelResolved?: (modelId: string) => void;
  reasoningEffort?: ReasoningEffort;
  onAppsCaptured?: (
    apps: Array<{ id: string; title: string; kind: 'web' | 'live' }>,
  ) => void;
  resolveAddressedAgentPresentation?: (
    content: string,
  ) => AssistantPresentation | null;
}

function mutatesAgentList(content: string): boolean {
  const parts = content.trim().split(/\s+/);
  const command = parts[0]?.replace(/^\/+/, '').toLowerCase();
  const subcommand = parts[1]?.toLowerCase();
  return (
    (command === 'agent' || command === 'agents') &&
    (subcommand === 'create' || subcommand === 'install')
  );
}

function parseAgentSwitchTarget(content: string): string | null {
  const parts = content.trim().split(/\s+/);
  const command = parts[0]?.replace(/^\/+/, '').toLowerCase();
  if (command !== 'agent' && command !== 'agents') return null;
  if (parts[1]?.toLowerCase() !== 'switch') return null;
  const target = parts[2]?.trim();
  return target && !/\s/.test(target) ? target : null;
}

function isAgentSwitchSuccess(text: string): boolean {
  return /^Session agent set to\b/i.test(text.trim());
}

function commandStartsBootstrapAutostart(text: string): boolean {
  return /\bBOOTSTRAP\.md\b/i.test(text);
}

export interface UseChatStreamReturn {
  /** Returns true when a turn completed, false when rejected or failed. */
  sendMessage: (
    content: string,
    media: MediaItem[],
    opts?: {
      hideUser?: boolean;
      appBuild?: boolean;
      appCategory?: string;
      appKind?: 'web' | 'live';
    },
  ) => Promise<boolean>;
  /**
   * Hands `content` to the running turn of `sessionId`. False means nothing
   * happened and the caller sends it as a turn once this one ends.
   */
  steerMessage: (sessionId: string, content: string) => Promise<boolean>;
  stopRequest: () => Promise<void>;
  isStreaming: boolean;
  /** The message ID currently being streamed, or null. */
  streamingMsgId: string | null;
  /** The session ID currently running, or null when idle. */
  activeSessionId: string | null;
  isActive: () => boolean;
}

export function useChatStream(
  options: UseChatStreamOptions,
): UseChatStreamReturn {
  const {
    token,
    userId,
    getSessionId,
    setError,
    refreshRecent,
    onSessionIdCorrection,
    onModelResolved,
    reasoningEffort,
    onAppsCaptured,
    resolveAddressedAgentPresentation,
  } = options;

  const queryClient = useQueryClient();
  const activeRequestRef = useRef<ActiveRequest | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  // Writes must be bound to the sessionId captured when the send started —
  // reading `getSessionId()` at write time would race with navigation and
  // clobber a different session's cache entry.
  const writeMessages = useCallback(
    (
      sessionId: string,
      updater: ChatUiMessage[] | ((prev: ChatUiMessage[]) => ChatUiMessage[]),
    ) => {
      const key = chatHistoryQueryKey(token, sessionId);
      queryClient.setQueryData<ChatHistoryUiData>(key, (prev) => {
        const prevMessages = prev?.messages ?? [];
        const nextMessages =
          typeof updater === 'function' ? updater(prevMessages) : updater;
        if (nextMessages === prevMessages) return prev;
        return {
          ...prev,
          messages: nextMessages,
          branchFamilies: prev?.branchFamilies ?? new Map(),
          requestedSessionId: prev?.requestedSessionId ?? sessionId,
          resolvedSessionId: prev?.resolvedSessionId ?? sessionId,
          agentId: prev?.agentId ?? null,
          bootstrapAutostart: prev?.bootstrapAutostart ?? null,
        };
      });
    },
    [queryClient, token],
  );

  const sendMessage = useCallback(
    async (
      content: string,
      media: MediaItem[],
      opts?: {
        hideUser?: boolean;
        appBuild?: boolean;
        appCategory?: string;
        appKind?: 'web' | 'live';
      },
    ) => {
      if (activeRequestRef.current) {
        setError(
          'Wait for the current run to finish before sending another message.',
        );
        return false;
      }

      const targetSessionId = getSessionId();
      const setMessages = (
        updater: ChatUiMessage[] | ((prev: ChatUiMessage[]) => ChatUiMessage[]),
      ) => writeMessages(targetSessionId, updater);
      const userMsgId = !opts?.hideUser ? nextMsgId() : null;
      const thinkingId = nextMsgId();
      const traceId = nextMsgId();
      const streamId = nextMsgId();
      const req: ActiveRequest = {
        controller: new AbortController(),
        sessionId: targetSessionId,
        thinkingId,
        streamId,
        messageRole: 'assistant',
        assistantText: '',
        lastRenderedText: '',
        pendingApproval: null,
        trace: [],
        traceVersion: 0,
        lastRenderedTraceVersion: 0,
        renderFrame: 0,
        stopping: false,
      };
      activeRequestRef.current = req;
      setError('');
      setStreamingMsgId(streamId);
      setActiveSessionId(targetSessionId);
      setIsStreaming(true);

      void queryClient.cancelQueries({
        queryKey: chatHistoryQueryKey(token, targetSessionId),
        exact: true,
      });

      if (userMsgId) {
        const addressedAgentPresentation =
          resolveAddressedAgentPresentation?.(content) ?? null;
        const userMsg: ChatMessage = {
          id: userMsgId,
          role: 'user',
          content,
          rawContent: content,
          sessionId: targetSessionId,
          media,
          artifacts: [],
          replayRequest: { content, media },
          addressedAgentPresentation,
        };
        setMessages((prev) => [...prev, userMsg]);
      }

      // The trace block precedes the thinking dots (and later the answer
      // bubble): activity rows stream in above the "still working" indicator.
      setMessages((prev) => [
        ...prev,
        {
          id: traceId,
          role: 'trace',
          content: '',
          sessionId: targetSessionId,
          steps: [],
          done: false,
          startedAt: Date.now(),
        } satisfies TraceChatMessage,
        {
          id: thinkingId,
          role: 'thinking',
          content: '',
          sessionId: targetSessionId,
        } satisfies ThinkingChatMessage,
      ]);

      const doRender = () => {
        req.renderFrame = 0;
        const traceChanged = req.traceVersion !== req.lastRenderedTraceVersion;
        if (
          req.assistantText === req.lastRenderedText &&
          !req.pendingApproval &&
          !traceChanged
        ) {
          return;
        }
        req.lastRenderedText = req.assistantText;
        req.lastRenderedTraceVersion = req.traceVersion;

        const text = req.assistantText;
        const approval = req.pendingApproval;
        const liveRole =
          req.messageRole === 'assistant' && !approval && req.trace.length > 0
            ? 'draft'
            : req.messageRole;
        // Fresh step copies so React re-renders on later in-place mutations.
        const traceSteps = traceChanged
          ? req.trace.map((step) => ({ ...step }))
          : null;

        setMessages((prev) => {
          const withTrace = traceSteps
            ? prev.map((m) =>
                m.id === traceId && m.role === 'trace'
                  ? { ...m, steps: traceSteps }
                  : m,
              )
            : prev;
          // Trace-only update: keep the thinking dots until the answer (or an
          // approval card) actually starts, so no empty bubble flashes in.
          if (!text && !approval) {
            return withTrace.filter((m) => m.id !== streamId);
          }
          const liveRoutingTrace = withTrace.find(
            (m) => m.id === thinkingId || m.id === streamId,
          )?.routingTrace;
          const withoutThinking = withTrace.filter((m) => m.id !== thinkingId);
          const existing = withoutThinking.find((m) => m.id === streamId);
          if (existing) {
            return withoutThinking.map((m) =>
              m === existing
                ? {
                    ...m,
                    routingTrace: liveRoutingTrace,
                    role: liveRole,
                    content: text,
                    pendingApproval: approval,
                  }
                : m,
            );
          }
          return [
            ...withoutThinking,
            {
              id: streamId,
              routingTrace: liveRoutingTrace,
              role: liveRole,
              content: text,
              sessionId: req.sessionId,
              artifacts: [],
              pendingApproval: approval,
            },
          ];
        });
      };

      const flushRender = () => {
        if (req.renderFrame) {
          cancelAnimationFrame(req.renderFrame);
          req.renderFrame = 0;
        }
        doRender();
      };

      const scheduleRender = () => {
        if (req.renderFrame) return;
        req.renderFrame = requestAnimationFrame(doRender);
      };

      const pushThinkingDelta = (delta: string) => {
        if (!delta) return;
        const last = req.trace.at(-1);
        if (last?.kind === 'thinking') {
          last.text += delta;
        } else {
          req.trace.push({ kind: 'thinking', text: delta });
        }
        req.traceVersion += 1;
        scheduleRender();
      };

      const moveAssistantTextIntoTraceDraft = () => {
        const draftText = req.assistantText.trim();
        if (!draftText.trim()) return;
        req.trace.push({ kind: 'draft', text: draftText });
        req.assistantText = '';
        req.lastRenderedText = '';
      };

      const pushToolEvent = (event: ChatStreamToolEvent) => {
        if (event.phase === 'start') {
          moveAssistantTextIntoTraceDraft();
          req.trace.push({
            kind: 'tool',
            toolName: event.toolName,
            toolCallId: event.toolCallId,
            status: 'running',
            argsPreview: event.preview || undefined,
          });
        } else {
          // Match the running call with this call id — parallel same-name
          // tools finish out of order. A gateway without call ids sends none
          // on either phase: then the most recent running call of this tool.
          let started: TraceToolStep | undefined;
          for (let i = req.trace.length - 1; i >= 0; i--) {
            const step = req.trace[i];
            if (
              step?.kind === 'tool' &&
              step.status === 'running' &&
              step.toolName === event.toolName &&
              step.toolCallId === event.toolCallId
            ) {
              started = step;
              break;
            }
          }
          if (started) {
            started.status = 'done';
            started.durationMs = event.durationMs;
            started.resultPreview = event.preview || undefined;
            started.browser = event.browser;
            started.signIn = event.browser?.signIn;
            started.paymentCard = event.browser?.paymentCard;
            started.slideSamples = event.slideSamples;
          } else {
            req.trace.push({
              kind: 'tool',
              toolName: event.toolName,
              status: 'done',
              durationMs: event.durationMs,
              resultPreview: event.preview || undefined,
              browser: event.browser,
              signIn: event.browser?.signIn,
              paymentCard: event.browser?.paymentCard,
              slideSamples: event.slideSamples,
            });
          }
        }
        req.traceVersion += 1;
        scheduleRender();
      };

      // Collapse the trace once the run ends; a run with no activity leaves no
      // trace row at all.
      const finalizeTrace = (msgs: ChatUiMessage[]): ChatUiMessage[] => {
        if (req.trace.length === 0) {
          return msgs.filter((m) => m.id !== traceId);
        }
        const steps = req.trace.map((step) => ({ ...step }));
        return msgs.map((m) =>
          m.id === traceId && m.role === 'trace'
            ? { ...m, steps, done: true, finishedAt: Date.now() }
            : m,
        );
      };

      try {
        const viewContexts = currentMcpAppContexts();
        const result: ChatStreamResult = await requestChatStream('/api/chat', {
          token,
          body: {
            sessionId: targetSessionId,
            channelId: 'web',
            userId,
            username: 'web',
            content,
            stream: true,
            mcpApps: true,
            ...(viewContexts.length > 0 ? { mcpAppContext: viewContexts } : {}),
            ...(media.length > 0 ? { media } : {}),
            ...(opts?.appBuild ? { appBuild: true } : {}),
            ...(opts?.appCategory ? { appCategory: opts.appCategory } : {}),
            ...(opts?.appKind ? { appKind: opts.appKind } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
          },
          signal: req.controller.signal,
          callbacks: {
            onRoutingTrace: (trace) => {
              req.routingTrace = trace;
              setMessages((prev) =>
                prev.map((message) =>
                  message.id === thinkingId || message.id === streamId
                    ? { ...message, routingTrace: trace }
                    : message,
                ),
              );
            },
            onTextDelta: (delta, event) => {
              if (event?.outputPresentation?.visible === false) return;
              req.assistantText += delta;
              scheduleRender();
            },
            onApproval: (event) => {
              req.pendingApproval = event;
              req.messageRole = 'approval';
              if (!req.assistantText.trim()) {
                req.assistantText = buildApprovalSummary(event);
              }
              scheduleRender();
            },
            onThinkingDelta: pushThinkingDelta,
            onToolEvent: pushToolEvent,
          },
        });

        req.routingTrace = result.routingTrace ?? null;
        if (result.status === 'error') {
          throw new Error(result.error || result.result || 'Unknown error');
        }

        if (result.sessionId && result.sessionId !== targetSessionId) {
          onSessionIdCorrection(result.sessionId);
        }

        const resolvedModel = result.model?.trim();
        if (resolvedModel) {
          onModelResolved?.(resolvedModel);
        }

        // Only pop the preview for explicit app builds/refreshes — regular
        // chats still capture HTML to the gallery, just without interrupting.
        if (opts?.appBuild && result.apps && result.apps.length > 0) {
          onAppsCaptured?.(result.apps);
        }

        flushRender();

        const finalText = result.result ?? req.assistantText ?? '';
        const finalApproval = result.pendingApproval
          ? { ...result.pendingApproval, type: 'approval' as const }
          : req.pendingApproval;
        const finalArtifacts = result.artifacts ?? [];
        const addressedAgentId =
          typeof result.addressEnvelope?.to === 'string'
            ? result.addressEnvelope.to
            : null;
        if (!result.messageRole) {
          throw new Error('Gateway chat result is missing messageRole.');
        }
        const finalRole: ChatMessage['role'] = result.messageRole;
        // A slash command that produced no visible output (and no artifacts)
        // leaves no bubble — like a shell command that succeeds silently.
        const isSilentCommand =
          finalRole === 'command' &&
          finalText.trim().length === 0 &&
          finalArtifacts.length === 0;
        const isHiddenByPresentation =
          result.outputPresentation?.visible === false &&
          finalArtifacts.length === 0 &&
          !finalApproval;
        const buildFinalizedMessage = (
          id: string,
          sessionId: string,
          base?: ChatUiMessage,
        ): ChatUiMessage => ({
          ...base,
          ...structuredReply(result),
          id,
          role: finalRole,
          content: finalText,
          sessionId,
          messageId: result.assistantMessageId ?? null,
          artifacts: finalArtifacts,
          assistantPresentation: result.assistantPresentation ?? null,
          routingTrace: result.routingTrace ?? null,
          pendingApproval: finalApproval,
          responseRating: null,
          replayRequest: { content, media },
          a2aDelivery: result.a2aDelivery ?? null,
        });

        setMessages((prev) => {
          const withoutThinking = finalizeTrace(prev).filter(
            (m) => m.id !== thinkingId,
          );
          const hasAssistant = withoutThinking.some((m) => m.id === streamId);
          const finalizeMessage = (m: ChatUiMessage): ChatUiMessage => {
            if (m.id === streamId) {
              return buildFinalizedMessage(
                streamId,
                result.sessionId ?? m.sessionId,
                m,
              );
            }
            if (userMsgId && m.id === userMsgId && m.role === 'user') {
              return {
                ...m,
                addressedAgentPresentation: addressedAgentId
                  ? (result.assistantPresentation ?? null)
                  : null,
                messageId: m.messageId ?? result.userMessageId ?? null,
                sessionId: result.sessionId ?? m.sessionId,
              };
            }
            return m;
          };

          // Drop the placeholder bubble for metadata-hidden output, but still
          // finalize the user echo (e.g. its server messageId).
          if (isSilentCommand || isHiddenByPresentation) {
            return withoutThinking
              .filter((m) => m.id !== streamId)
              .map(finalizeMessage);
          }

          const finalized = withoutThinking.map(finalizeMessage);
          if (hasAssistant) return finalized;

          return [
            ...finalized,
            buildFinalizedMessage(streamId, result.sessionId ?? req.sessionId),
          ];
        });

        refreshRecent();
        const switchedAgentId =
          finalRole === 'command' && isAgentSwitchSuccess(finalText)
            ? parseAgentSwitchTarget(content)
            : null;
        if (switchedAgentId) {
          const switchedSessionId = result.sessionId ?? targetSessionId;
          const switchedHistoryKey = chatHistoryQueryKey(
            token,
            switchedSessionId,
          );
          queryClient.setQueryData<ChatHistoryUiData>(
            switchedHistoryKey,
            (prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                agentId: switchedAgentId,
                bootstrapAutostart: commandStartsBootstrapAutostart(finalText)
                  ? {
                      status: 'starting',
                      fileName: 'BOOTSTRAP.md',
                    }
                  : prev.bootstrapAutostart,
              };
            },
          );
          void queryClient.invalidateQueries({
            queryKey: switchedHistoryKey,
            refetchType: 'none',
          });
          void queryClient.invalidateQueries({
            queryKey: ['chat-context', token, switchedSessionId],
          });
        }
        if (finalRole === 'command' && mutatesAgentList(content)) {
          void queryClient.invalidateQueries({
            queryKey: ['agents-list', token],
          });
        }
        if (result.a2aDelivery) {
          const historyKey = chatHistoryQueryKey(
            token,
            result.sessionId ?? targetSessionId,
          );
          for (const delayMs of A2A_REPLY_HISTORY_REFRESH_DELAYS_MS) {
            window.setTimeout(() => {
              void queryClient.invalidateQueries({ queryKey: historyKey });
            }, delayMs);
          }
        }
      } catch (err) {
        if (req.renderFrame) cancelAnimationFrame(req.renderFrame);
        const errorText = getErrorMessage(err);
        setMessages((prev) => {
          const withoutThinking = finalizeTrace(prev)
            .filter((m) => m.id !== thinkingId)
            .map((message) =>
              message.routingTrace?.status === 'running'
                ? {
                    ...message,
                    routingTrace: {
                      ...message.routingTrace,
                      status: 'error' as const,
                    },
                  }
                : message,
            );
          if (req.stopping) return withoutThinking;
          return [
            ...withoutThinking,
            {
              id: nextMsgId(),
              role: 'system',
              content: `Error: ${errorText}`,
              routingTrace: req.routingTrace
                ? { ...req.routingTrace, status: 'error' }
                : null,
              sessionId: targetSessionId,
            },
          ];
        });
        return false;
      } finally {
        activeRequestRef.current = null;
        setActiveSessionId(null);
        setIsStreaming(false);
        setStreamingMsgId(null);
      }

      return true;
    },
    [
      token,
      userId,
      getSessionId,
      writeMessages,
      onSessionIdCorrection,
      onModelResolved,
      reasoningEffort,
      onAppsCaptured,
      resolveAddressedAgentPresentation,
      queryClient,
      setError,
      refreshRecent,
    ],
  );

  const steerMessage = useCallback(
    async (sessionId: string, content: string) => {
      const req = activeRequestRef.current;
      if (!req || req.stopping || req.sessionId !== sessionId) return false;
      let accepted = false;
      try {
        ({ accepted } = await steerChat(token, sessionId, content));
      } catch {
        return false;
      }
      if (!accepted) return false;
      if (activeRequestRef.current !== req) {
        // The turn ended first and stored the note: reload to show it.
        void queryClient.invalidateQueries({
          queryKey: chatHistoryQueryKey(token, sessionId),
        });
        return true;
      }
      const note: ChatMessage = {
        id: nextMsgId(),
        role: 'user',
        content,
        rawContent: content,
        sessionId,
        media: [],
        artifacts: [],
      };
      writeMessages(sessionId, (prev) => {
        const at = prev.findIndex(
          (m) => m.id === req.thinkingId || m.id === req.streamId,
        );
        return at < 0
          ? [...prev, note]
          : [...prev.slice(0, at), note, ...prev.slice(at)];
      });
      return true;
    },
    [token, queryClient, writeMessages],
  );

  const stopRequest = useCallback(async () => {
    const req = activeRequestRef.current;
    if (!req || req.stopping) return;
    req.stopping = true;
    try {
      await executeCommand(token, req.sessionId, userId, ['stop']);
    } catch (err) {
      setError(`Failed to stop: ${getErrorMessage(err)}`);
    } finally {
      req.controller.abort();
    }
  }, [token, userId, setError]);

  const isActive = useCallback(() => activeRequestRef.current !== null, []);

  return {
    sendMessage,
    steerMessage,
    stopRequest,
    isStreaming,
    streamingMsgId,
    activeSessionId,
    isActive,
  };
}
