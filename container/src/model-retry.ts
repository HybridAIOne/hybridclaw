/**
 * Primary and auxiliary model calls share retry eligibility, limits and delays.
 * Unlike provider routing, this never selects another model or repeats tools;
 * callers still decide whether replay is safe after visible streaming output.
 */

import { parseBooleanWithDefault } from '@hybridclaw/shared/boolean-utils';
import { ExecutionDeadlineError } from '@hybridclaw/shared/execution-deadline';
import type { RuntimeProviderId } from './providers/shared.js';
import { ProviderRequestError } from './providers/shared.js';

// Existing primary-call defaults, shared with auxiliary calls (Codex fix,
// 2026-11-08). Model fallback and streaming replay decisions remain separate.
const RETRY_ENABLED = parseBooleanWithDefault(
  process.env.HYBRIDCLAW_RETRY_ENABLED,
  true,
);
const RETRY_MAX_ATTEMPTS = Math.max(
  1,
  parseInt(process.env.HYBRIDCLAW_RETRY_MAX_ATTEMPTS || '3', 10),
);
const RETRY_BASE_DELAY_MS = Math.max(
  100,
  parseInt(process.env.HYBRIDCLAW_RETRY_BASE_DELAY_MS || '2000', 10),
);
const RETRY_MAX_DELAY_MS = Math.max(
  RETRY_BASE_DELAY_MS,
  parseInt(process.env.HYBRIDCLAW_RETRY_MAX_DELAY_MS || '8000', 10),
);

const TRANSIENT_NETWORK_ERROR_RE =
  /fetch failed|network|socket|timeout|timed out|ECONNRESET|ECONNREFUSED|EAI_AGAIN|terminated/i;
const TRANSIENT_CODEX_STREAM_ERROR_RE =
  /an error occurred while processing your request|request id [0-9a-f-]{8}-[0-9a-f-]{27}|streaming response ended without payload|stream ended without payload|response\.incomplete|response\.failed/i;
// How providers say the prompt does not fit the context window: the
// OpenAI-style code (also forwarded by HybridAI), Anthropic, Gemini, xAI,
// Kimi, and the local servers (llama.cpp, LM Studio, Ollama, vLLM). Output
// caps and token quotas are deliberately absent: shrinking history fixes
// neither.
const CONTEXT_WINDOW_EXCEEDED_RE =
  /context_length_exceeded|exceed_context_size|prompt is too long|input is too long|input token count|maximum (?:context|prompt) length|context length of only|model token limit|(?:exceed(?:s|ed)?|greater than) (?:[\w']+ ){0,3}context (?:window|length|limit|size)/i;
// A provider refusing to stream this request, e.g. OpenAI's `"param": "stream"`
// for a model the organization may not stream. `\b` skips "upstream".
const STREAM_REJECTED_RE = /\bstream/i;
const MAX_ERROR_DETAIL_DEPTH = 3;

interface ErrorLike {
  cause?: unknown;
  code?: unknown;
  errors?: unknown;
  hostname?: unknown;
  message?: unknown;
}

interface ErrorDetails {
  code: string;
  host: string;
  message: string;
}

function getOwnErrorDetails(error: unknown): ErrorDetails {
  if (typeof error === 'string') {
    return {
      code: '',
      host: '',
      message: error,
    };
  }
  if (!error || typeof error !== 'object') {
    return {
      code: '',
      host: '',
      message: '',
    };
  }

  const candidate = error as ErrorLike;
  return {
    code:
      typeof candidate.code === 'string' ? candidate.code.toUpperCase() : '',
    host:
      typeof candidate.hostname === 'string' ? candidate.hostname.trim() : '',
    message: typeof candidate.message === 'string' ? candidate.message : '',
  };
}

function findErrorDetails(error: unknown, depth = 0): ErrorDetails {
  if (depth > MAX_ERROR_DETAIL_DEPTH || error == null) {
    return {
      code: '',
      host: '',
      message: '',
    };
  }

  const details = getOwnErrorDetails(error);
  if (details.code || details.host) {
    return details;
  }

  if (error && typeof error === 'object') {
    const candidate = error as ErrorLike;
    if (Array.isArray(candidate.errors)) {
      for (const nested of candidate.errors) {
        const nestedDetails = findErrorDetails(nested, depth + 1);
        if (nestedDetails.code || nestedDetails.host || nestedDetails.message) {
          return nestedDetails;
        }
      }
    }

    const causeDetails = findErrorDetails(candidate.cause, depth + 1);
    if (causeDetails.code || causeDetails.host || causeDetails.message) {
      return causeDetails;
    }
  }

  return details;
}

function resolveHost(baseUrl?: string): string {
  try {
    return baseUrl ? new URL(baseUrl).hostname || '' : '';
  } catch {
    return '';
  }
}

function formatConnectionTarget(host: string): string {
  return host ? `connection to ${host}` : 'connection';
}

export function formatModelErrorForLog(
  error: unknown,
  baseUrl?: string,
): string {
  if (error instanceof ProviderRequestError) {
    return error.message;
  }

  const details = findErrorDetails(error);
  const code = details.code;
  const host = details.host || resolveHost(baseUrl);
  const message = details.message || String(error);

  switch (code) {
    case 'ENOTFOUND':
      return host ? `DNS lookup failed for ${host}` : 'DNS lookup failed';
    case 'EAI_AGAIN':
      return host
        ? `DNS lookup for ${host} is temporarily unavailable`
        : 'DNS lookup is temporarily unavailable';
    case 'ETIMEDOUT':
    case 'ESOCKETTIMEDOUT':
    case 'UND_ERR_CONNECT_TIMEOUT':
    case 'UND_ERR_HEADERS_TIMEOUT':
    case 'UND_ERR_BODY_TIMEOUT':
      return `${formatConnectionTarget(host)} timed out`;
    case 'ECONNREFUSED':
      return `${formatConnectionTarget(host)} was refused`;
    case 'ECONNRESET':
      return `${formatConnectionTarget(host)} was reset`;
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return host ? `Host ${host} is unreachable` : 'Network is unreachable';
    case 'ERR_SOCKET_CLOSED':
    case 'UND_ERR_SOCKET':
    case 'EPIPE':
      return 'Socket closed unexpectedly';
    default:
      if (TRANSIENT_NETWORK_ERROR_RE.test(message)) {
        return host
          ? `Model API at ${host} is temporarily unavailable`
          : 'Model API is temporarily unavailable';
      }
      return message;
  }
}

/** True when the provider rejected the request because the prompt is too long. */
export function isContextWindowExceededError(error: unknown): boolean {
  const text =
    error instanceof ProviderRequestError
      ? error.body
      : error instanceof Error
        ? error.message
        : String(error);
  return CONTEXT_WINDOW_EXCEEDED_RE.test(text);
}

export function shouldFallbackFromStreamError(error: unknown): boolean {
  if (error instanceof ProviderRequestError) {
    // An HTTP error rejects the request, not the stream: the same body fails
    // the same way without streaming, and transient statuses re-stream
    // through the retry path. Replaying without streaming would only hide the
    // reply until it is complete. The exception is a 4xx that names streaming.
    return (
      error.status >= 400 &&
      error.status <= 499 &&
      error.status !== 429 &&
      STREAM_REJECTED_RE.test(error.body)
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  if (!message.trim()) return false;
  // Keep 429 on retry/backoff path; fallback does not help throttling.
  if (/429|rate.?limit/i.test(message)) return false;
  return (
    TRANSIENT_NETWORK_ERROR_RE.test(message) ||
    TRANSIENT_CODEX_STREAM_ERROR_RE.test(message)
  );
}

export function shouldDowngradeStreamToNonStreaming(
  provider: RuntimeProviderId | undefined,
  error: unknown,
): boolean {
  if (provider === 'openai-codex') return false;
  return shouldFallbackFromStreamError(error);
}

export function canReplayModelRequestAfterStreamError(params: {
  receivedTextDelta: boolean;
  textDeltasVisible: boolean;
}): boolean {
  // Reissuing a request after partial text reached the client duplicates the
  // visible prefix when the next attempt starts from the beginning.
  return !params.receivedTextDelta || !params.textDeltasVisible;
}

export function isRetryableModelError(error: unknown): boolean {
  if (error instanceof ProviderRequestError) {
    return (
      error.status === 408 ||
      error.status === 429 ||
      error.status === 529 ||
      (error.status >= 500 && error.status <= 504)
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return (
    TRANSIENT_NETWORK_ERROR_RE.test(message) ||
    TRANSIENT_CODEX_STREAM_ERROR_RE.test(message)
  );
}

// 60 s (agent call, 2026-09-27, pending owner review): a provider that asks for
// a longer wait fails the call now, so model routing can fall back instead of
// holding the turn.
const MAX_RETRY_AFTER_MS = 60_000;

/**
 * Wait before the next attempt: the backoff with ±20% jitter, so concurrent
 * sessions do not retry in lockstep, stretched to the provider's Retry-After.
 * Null when the provider asks for more than MAX_RETRY_AFTER_MS.
 */
export function retryDelayMs(backoffMs: number, error: unknown): number | null {
  const jittered = Math.round(backoffMs * (0.8 + Math.random() * 0.4));
  const requested =
    error instanceof ProviderRequestError ? error.retryAfterMs : undefined;
  if (requested === undefined) return jittered;
  if (requested > MAX_RETRY_AFTER_MS) return null;
  return Math.max(jittered, requested);
}

/** Delay after this failed attempt, or null when no further attempt is allowed. */
export function modelRetryDelayMs(
  attempt: number,
  error: unknown,
): number | null {
  if (error instanceof ExecutionDeadlineError) return null;
  if (
    !RETRY_ENABLED ||
    !(attempt < RETRY_MAX_ATTEMPTS) ||
    !isRetryableModelError(error)
  ) {
    return null;
  }
  return retryDelayMs(
    Math.min(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), RETRY_MAX_DELAY_MS),
    error,
  );
}
