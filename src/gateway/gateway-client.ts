import type { GatewayHealthResponse } from '@hybridclaw/contracts/gateway-health';
import { normalizeBaseUrl } from '@hybridclaw/shared/base-url';
import { errorMessage } from '@hybridclaw/shared/errors';
import type { SkillConfigChannelKind } from '../channels/channel.js';
import {
  GATEWAY_API_TOKEN,
  GATEWAY_CLIENT_BASE_URL,
} from '../config/config.js';
import {
  GATEWAY_PROACTIVE_PATH,
  type GatewayAdminMcpOAuthStartResponse,
  type GatewayAdminMcpOAuthStatusResponse,
  type GatewayAdminMcpResponse,
  type GatewayAdminSkillsResponse,
  type GatewayAdminSuspendedSession,
  type GatewayChatApprovalEvent,
  type GatewayChatRequestBody,
  type GatewayChatResult,
  type GatewayChatStreamEvent,
  type GatewayChatStreamResultEvent,
  type GatewayChatTextDeltaEvent,
  type GatewayChatThinkingDeltaEvent,
  type GatewayChatToolProgressEvent,
  type GatewayCommandRequest,
  type GatewayCommandResult,
  type GatewayHistoryResponse,
  type GatewayMediaItem,
  type GatewayMediaUploadResult,
  type GatewayPluginCommandSummary,
  type GatewayProactiveMessage,
  type GatewayProactivePullResponse,
  type GatewayStatus,
  renderGatewayCommand,
} from './gateway-types.js';

export type {
  GatewayAdminSkillsResponse,
  GatewayChatApprovalEvent,
  GatewayChatResult,
  GatewayChatStreamEvent,
  GatewayCommandResult,
  GatewayHistoryResponse,
  GatewayMediaItem,
  GatewayMediaUploadResult,
  GatewayPluginCommandSummary,
  GatewayProactiveMessage,
  GatewayProactivePullResponse,
  GatewayStatus,
};
export { renderGatewayCommand };
export type GatewayChatRequest = GatewayChatRequestBody;

function gatewayUrl(pathname: string): string {
  const base = normalizeBaseUrl(GATEWAY_CLIENT_BASE_URL);
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${base}${path}`;
}

function authHeaders(): Record<string, string> {
  if (!GATEWAY_API_TOKEN) return {};
  return { Authorization: `Bearer ${GATEWAY_API_TOKEN}` };
}

export async function gatewayResetAgent(
  agentId: string,
  deleteHistory = true,
): Promise<{ agentId: string; deletedSessions: number }> {
  return requestJson(`/api/admin/agents/${encodeURIComponent(agentId)}/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ confirmation: 'RESET AGENT', deleteHistory }),
  });
}

export async function gatewayAdoptAgent(params: {
  to: string;
  from?: string;
  sessions: Array<{ from: string; to: string }>;
}): Promise<Record<string, unknown> & { status: string }> {
  return requestJson(
    `/api/admin/agents/${encodeURIComponent(params.to)}/adopt`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({
        confirmation: 'ADOPT AGENT',
        ...(params.from ? { from: params.from } : {}),
        sessions: params.sessions,
      }),
    },
  );
}

async function requestJson<T>(pathname: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(gatewayUrl(pathname), init);
  } catch (err) {
    const detail = errorMessage(err);
    throw new Error(
      `Gateway request failed (${GATEWAY_CLIENT_BASE_URL}): ${detail}`,
    );
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      typeof payload.text === 'string' && payload.text.trim()
        ? payload.text
        : typeof payload.error === 'string'
          ? payload.error
          : `${response.status} ${response.statusText}`;
    throw new Error(`Gateway error: ${message}`);
  }
  return payload as T;
}

export async function gatewayCommand(
  params: GatewayCommandRequest,
): Promise<GatewayCommandResult> {
  return requestJson<GatewayCommandResult>('/api/command', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
    },
    body: JSON.stringify(params),
  });
}

export async function gatewayChat(
  params: GatewayChatRequest,
  signal?: AbortSignal,
): Promise<GatewayChatResult> {
  return requestJson<GatewayChatResult>('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
    },
    body: JSON.stringify(params),
    signal,
  });
}

export async function gatewayListInteractiveEscalations(): Promise<{
  sessions: GatewayAdminSuspendedSession[];
}> {
  return requestJson<{ sessions: GatewayAdminSuspendedSession[] }>(
    '/api/interactive-escalations',
    {
      method: 'GET',
      headers: authHeaders(),
    },
  );
}

export async function gatewayResumeInteractiveEscalation(params: {
  sessionId: string;
  approvalId: string;
  text: string;
}): Promise<unknown> {
  return requestJson<unknown>('/api/interactive-escalations/resume', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
    },
    body: JSON.stringify(params),
  });
}

export async function gatewayUploadMedia(params: {
  filename: string;
  body: ArrayBuffer | Blob | Buffer;
  mimeType?: string | null;
  signal?: AbortSignal;
}): Promise<GatewayMediaUploadResult> {
  const body =
    params.body instanceof Blob || params.body instanceof ArrayBuffer
      ? params.body
      : new Uint8Array(params.body);
  return requestJson<GatewayMediaUploadResult>('/api/media/upload', {
    method: 'POST',
    headers: {
      'Content-Type':
        String(params.mimeType || '').trim() || 'application/octet-stream',
      'X-Hybridclaw-Filename': encodeURIComponent(params.filename),
      ...authHeaders(),
    },
    body,
    signal: params.signal,
  });
}

export async function gatewayChatStream(
  params: GatewayChatRequest & { stream: true },
  onEvent: (event: GatewayChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<GatewayChatResult> {
  const response = await fetch(gatewayUrl('/api/chat'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson',
      ...authHeaders(),
    },
    body: JSON.stringify({ ...params, stream: true }),
    signal,
  });

  if (!response.ok) {
    const errorText =
      (await response.text().catch(() => '')).trim() ||
      `${response.status} ${response.statusText}`;
    throw new Error(`Gateway error: ${errorText}`);
  }

  const parser = createResponseParser(onEvent);
  if (!response.body) {
    const text =
      (await response.text().catch(() => '')).trim() ||
      `${response.status} ${response.statusText}`;
    const parsed = parser(text);
    if (!parsed || parsed.type !== 'result') {
      throw new Error(`Malformed gateway response: ${text}`);
    }
    return parsed.result;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: GatewayChatResult | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const raw of lines) {
        const parsed = parser(raw);
        if (parsed?.type === 'result') {
          finalResult = parsed.result;
        }
      }
    }

    if (buffer.trim()) {
      const parsed = parser(buffer);
      if (parsed?.type === 'result') {
        finalResult = parsed.result;
      }
    }
  } finally {
    reader.releaseLock();
    decoder.decode();
  }

  if (finalResult) return finalResult;
  throw new Error('Gateway stream ended without a result payload.');
}

function createResponseParser(
  onEvent: (event: GatewayChatStreamEvent) => void,
): (line: string) => GatewayChatStreamEvent | null {
  return (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return null;

    let parsed: GatewayChatStreamEvent & {
      status?: string;
      result?: GatewayChatResult;
      toolsUsed?: unknown[];
    };
    try {
      parsed = JSON.parse(trimmed) as GatewayChatStreamEvent & {
        status?: string;
        result?: GatewayChatResult;
        toolsUsed?: unknown[];
      };
    } catch {
      return null;
    }

    if (!parsed || typeof parsed !== 'object') {
      return null;
    }

    if (
      parsed.type === 'result' &&
      parsed.result &&
      typeof (parsed.result as GatewayChatResult).status === 'string' &&
      Array.isArray((parsed.result as GatewayChatResult).toolsUsed)
    ) {
      return parsed as GatewayChatStreamResultEvent;
    }

    if (
      typeof parsed.status === 'string' &&
      parsed.status &&
      Array.isArray(parsed.toolsUsed)
    ) {
      return {
        type: 'result',
        result: parsed as unknown as GatewayChatResult,
      };
    }

    if (
      parsed.type === 'tool' &&
      parsed.toolName &&
      (parsed.phase === 'start' || parsed.phase === 'finish')
    ) {
      const toolEvent = parsed as GatewayChatToolProgressEvent;
      onEvent(toolEvent);
      return null;
    }

    if (parsed.type === 'text' && typeof parsed.delta === 'string') {
      const textEvent = parsed as GatewayChatTextDeltaEvent;
      onEvent(textEvent);
      return null;
    }

    if (parsed.type === 'thinking' && typeof parsed.delta === 'string') {
      const thinkingEvent = parsed as GatewayChatThinkingDeltaEvent;
      onEvent(thinkingEvent);
      return null;
    }

    if (
      parsed.type === 'approval' &&
      typeof parsed.approvalId === 'string' &&
      typeof parsed.prompt === 'string'
    ) {
      const approvalEvent = parsed as GatewayChatApprovalEvent;
      onEvent(approvalEvent);
      return null;
    }

    return null;
  };
}

export async function gatewayStatus(): Promise<GatewayStatus> {
  return requestJson<GatewayStatus>('/api/status', {
    method: 'GET',
    headers: authHeaders(),
  });
}

export async function gatewayHealth(): Promise<GatewayHealthResponse> {
  return requestJson<GatewayHealthResponse>('/health', { method: 'GET' });
}

export async function fetchGatewayAdminSkills(): Promise<GatewayAdminSkillsResponse> {
  return requestJson<GatewayAdminSkillsResponse>('/api/admin/skills', {
    method: 'GET',
    headers: authHeaders(),
  });
}

export async function saveGatewayAdminSkillEnabled(params: {
  name: string;
  enabled: boolean;
  channel?: SkillConfigChannelKind;
}): Promise<GatewayAdminSkillsResponse> {
  return requestJson<GatewayAdminSkillsResponse>('/api/admin/skills', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
    },
    body: JSON.stringify(params),
  });
}

export async function fetchGatewayAdminMcp(): Promise<GatewayAdminMcpResponse> {
  return requestJson<GatewayAdminMcpResponse>('/api/admin/mcp', {
    method: 'GET',
    headers: authHeaders(),
  });
}

export async function saveGatewayAdminMcpServer(params: {
  name: string;
  config: unknown;
}): Promise<GatewayAdminMcpResponse> {
  return requestJson<GatewayAdminMcpResponse>('/api/admin/mcp', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
    },
    body: JSON.stringify(params),
  });
}

export async function startGatewayMcpOAuth(
  name: string,
): Promise<GatewayAdminMcpOAuthStartResponse> {
  return requestJson<GatewayAdminMcpOAuthStartResponse>(
    '/api/admin/mcp/oauth/start',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
      },
      body: JSON.stringify({ name }),
    },
  );
}

export async function fetchGatewayMcpOAuthStatus(
  name: string,
): Promise<GatewayAdminMcpOAuthStatusResponse> {
  const params = new URLSearchParams({ name });
  return requestJson<GatewayAdminMcpOAuthStatusResponse>(
    `/api/admin/mcp/oauth/status?${params.toString()}`,
    {
      method: 'GET',
      headers: authHeaders(),
    },
  );
}

export async function gatewayPullProactive(
  channelId: string,
  limit = 20,
): Promise<GatewayProactivePullResponse> {
  const params = new URLSearchParams({
    channelId,
    limit: String(Math.max(1, Math.floor(limit))),
  });
  return requestJson<GatewayProactivePullResponse>(
    `${GATEWAY_PROACTIVE_PATH}?${params.toString()}`,
    {
      method: 'GET',
      headers: authHeaders(),
    },
  );
}

export async function gatewayAcknowledgeProactive(
  channelId: string,
  claimToken: string,
  ids: number[],
): Promise<void> {
  await requestJson(GATEWAY_PROACTIVE_PATH, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId, claimToken, ids }),
  });
}

export async function gatewayHistory(
  sessionId: string,
  limit = 100,
  options?: {
    summarySinceMs?: number | null;
  },
): Promise<GatewayHistoryResponse> {
  const params = new URLSearchParams({
    sessionId,
    limit: String(Math.max(1, Math.floor(limit))),
  });
  if (
    typeof options?.summarySinceMs === 'number' &&
    Number.isFinite(options.summarySinceMs) &&
    options.summarySinceMs > 0
  ) {
    params.set('summarySinceMs', String(Math.floor(options.summarySinceMs)));
  }
  return requestJson<GatewayHistoryResponse>(
    `/api/history?${params.toString()}`,
    {
      method: 'GET',
      headers: authHeaders(),
    },
  );
}

export async function gatewayShutdown(): Promise<{
  status: string;
  message?: string;
}> {
  return requestJson<{ status: string; message?: string }>(
    '/api/admin/shutdown',
    {
      method: 'POST',
      headers: authHeaders(),
    },
  );
}
