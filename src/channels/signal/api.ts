import { randomUUID } from 'node:crypto';
import { readServerSentEvents } from '@hybridclaw/shared/provider-wire/server-sent-events';

export interface SignalSourceInfo {
  number?: string;
  uuid?: string;
  name?: string;
}

export interface SignalGroupInfo {
  groupId: string;
  groupName?: string;
}

export interface SignalDataMessage {
  timestamp: number;
  message?: string | null;
  groupInfo?: SignalGroupInfo | null;
  mentions?: Array<{ name?: string; number?: string; uuid?: string }>;
}

export interface SignalSentSyncMessage {
  timestamp: number;
  message?: string | null;
  destination?: string | null;
  destinationNumber?: string | null;
  destinationUuid?: string | null;
  destinations?: string[];
  groupInfo?: SignalGroupInfo | null;
}

export interface SignalSyncMessage {
  sentMessage?: SignalSentSyncMessage | null;
}

export interface SignalEnvelope {
  source: string;
  sourceNumber?: string;
  sourceUuid?: string;
  sourceName?: string;
  sourceDevice?: number;
  timestamp: number;
  dataMessage?: SignalDataMessage | null;
  syncMessage?: SignalSyncMessage | null;
}

export interface SignalReceiveEvent {
  account: string;
  envelope: SignalEnvelope;
}

interface SignalRpcResponse<T> {
  jsonrpc?: string;
  id?: string | number | null;
  result?: T;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

export class SignalRpcError extends Error {
  constructor(
    public readonly method: string,
    public readonly statusCode: number,
    public readonly errorCode: number | null,
    public readonly description: string,
  ) {
    super(
      `Signal RPC ${method} failed (${statusCode}${errorCode ? `/${errorCode}` : ''}): ${description}`,
    );
    this.name = 'SignalRpcError';
  }
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

export function normalizeSignalDaemonUrl(value: string): string {
  const trimmed = String(value || '').trim();
  if (!trimmed) {
    throw new Error('Signal daemon URL is required');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimTrailingSlashes(trimmed);
  }
  return trimTrailingSlashes(`http://${trimmed}`);
}

export async function callSignalRpc<T>(
  daemonUrl: string,
  method: string,
  params?: object,
  signal?: AbortSignal,
): Promise<T | null> {
  const baseUrl = normalizeSignalDaemonUrl(daemonUrl);
  const id = randomUUID();
  const body = JSON.stringify({ jsonrpc: '2.0', method, params, id });
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/v1/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Signal transport error';
    throw new SignalRpcError(method, 0, null, message);
  }

  if (response.status === 201) {
    return null;
  }

  const text = await response.text().catch(() => '');
  if (!response.ok && !text) {
    throw new SignalRpcError(
      method,
      response.status,
      null,
      `Signal RPC empty response`,
    );
  }

  let parsed: SignalRpcResponse<T> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as SignalRpcResponse<T>;
    } catch {
      parsed = null;
    }
  }

  if (parsed?.error) {
    throw new SignalRpcError(
      method,
      response.status,
      typeof parsed.error.code === 'number' ? parsed.error.code : null,
      parsed.error.message?.trim() || 'Signal RPC error',
    );
  }
  if (!response.ok || !parsed || !Object.hasOwn(parsed, 'result')) {
    throw new SignalRpcError(
      method,
      response.status,
      null,
      text.slice(0, 300) || 'Invalid Signal RPC envelope',
    );
  }
  return parsed.result as T;
}

export interface SignalSseSubscription {
  abort: () => void;
  done: Promise<void>;
}

export function streamSignalEvents(params: {
  daemonUrl: string;
  account?: string;
  onEvent: (event: SignalReceiveEvent) => void;
  onError?: (error: unknown) => void;
}): SignalSseSubscription {
  const controller = new AbortController();
  const baseUrl = normalizeSignalDaemonUrl(params.daemonUrl);
  const url = new URL(`${baseUrl}/api/v1/events`);
  if (params.account) {
    url.searchParams.set('account', params.account);
  }

  const done = (async () => {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      params.onError?.(error);
      return;
    }
    if (!response.ok || !response.body) {
      params.onError?.(
        new SignalRpcError(
          'events',
          response.status,
          null,
          response.statusText || 'SSE failed',
        ),
      );
      return;
    }

    const reader = response.body.getReader();
    try {
      for await (const sse of readServerSentEvents(() => reader.read())) {
        if (!sse.data) continue;
        if (sse.event && sse.event !== 'receive' && sse.event !== 'message') {
          continue;
        }
        try {
          const parsed = JSON.parse(sse.data) as SignalReceiveEvent;
          if (parsed?.envelope) {
            params.onEvent(parsed);
          }
        } catch (error) {
          params.onError?.(error);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        params.onError?.(error);
      }
    } finally {
      reader.releaseLock();
    }
  })();

  return {
    abort: () => controller.abort(),
    done,
  };
}
