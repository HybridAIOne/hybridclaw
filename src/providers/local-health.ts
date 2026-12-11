import { errorMessage } from '@hybridclaw/shared/errors';
import {
  LOCAL_ENDPOINTS,
  LOCAL_HEALTH_CHECK_ENABLED,
  LOCAL_HEALTH_CHECK_TIMEOUT_MS,
  LOCAL_LLAMACPP_BASE_URL,
  LOCAL_LLAMACPP_ENABLED,
  LOCAL_LMSTUDIO_BASE_URL,
  LOCAL_LMSTUDIO_ENABLED,
  LOCAL_OLLAMA_BASE_URL,
  LOCAL_OLLAMA_ENABLED,
  LOCAL_VLLM_API_KEY,
  LOCAL_VLLM_BASE_URL,
  LOCAL_VLLM_ENABLED,
} from '../config/config.js';
import { resolveOllamaApiBase } from './local-discovery.js';
import type { HealthCheckResult, LocalBackendType } from './local-types.js';
import { createOnDemandProbe } from './on-demand-probe.js';
import { isRecord, normalizeBaseUrl } from './utils.js';

const PROBE_TTL_MS = 30_000;

function hasEnabledLocalBackend(): boolean {
  return (
    LOCAL_OLLAMA_ENABLED ||
    LOCAL_LMSTUDIO_ENABLED ||
    LOCAL_LLAMACPP_ENABLED ||
    LOCAL_VLLM_ENABLED ||
    LOCAL_ENDPOINTS.some((endpoint) => endpoint.enabled)
  );
}

function buildOpenAICompatHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (String(apiKey || '').trim()) {
    headers.Authorization = `Bearer ${String(apiKey).trim()}`;
  }
  return headers;
}

async function fetchHealthJson(
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<unknown> {
  const response = await fetch(input, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return (await response.json()) as unknown;
}

export async function checkConnection(
  backend: LocalBackendType,
  baseUrl: string,
  timeoutMs = LOCAL_HEALTH_CHECK_TIMEOUT_MS,
  apiKey?: string,
): Promise<HealthCheckResult> {
  const startedAt = Date.now();
  const endpoint =
    backend === 'ollama'
      ? `${resolveOllamaApiBase(baseUrl)}/api/tags`
      : `${normalizeBaseUrl(baseUrl)}/models`;

  try {
    const payload = await fetchHealthJson(
      endpoint,
      {
        headers:
          backend === 'vllm' || String(apiKey || '').trim()
            ? buildOpenAICompatHeaders(apiKey)
            : undefined,
      },
      timeoutMs,
    );
    const modelCount =
      backend === 'ollama'
        ? isRecord(payload) && Array.isArray(payload.models)
          ? payload.models.length
          : undefined
        : isRecord(payload) && Array.isArray(payload.data)
          ? payload.data.length
          : undefined;
    return {
      backend,
      reachable: true,
      latencyMs: Date.now() - startedAt,
      ...(typeof modelCount === 'number' ? { modelCount } : {}),
    };
  } catch (error) {
    return {
      backend,
      reachable: false,
      latencyMs: Date.now() - startedAt,
      error: errorMessage(error),
    };
  }
}

export async function checkAllBackends(): Promise<
  Map<LocalBackendType, HealthCheckResult>
> {
  const next = new Map<LocalBackendType, HealthCheckResult>();
  if (!hasEnabledLocalBackend() || !LOCAL_HEALTH_CHECK_ENABLED) {
    return next;
  }

  const tasks: Array<Promise<HealthCheckResult>> = [];
  if (LOCAL_OLLAMA_ENABLED) {
    tasks.push(checkConnection('ollama', LOCAL_OLLAMA_BASE_URL));
  }
  if (LOCAL_LMSTUDIO_ENABLED) {
    tasks.push(checkConnection('lmstudio', LOCAL_LMSTUDIO_BASE_URL));
  }
  if (LOCAL_LLAMACPP_ENABLED) {
    tasks.push(checkConnection('llamacpp', LOCAL_LLAMACPP_BASE_URL));
  }
  if (LOCAL_VLLM_ENABLED) {
    tasks.push(
      checkConnection(
        'vllm',
        LOCAL_VLLM_BASE_URL,
        LOCAL_HEALTH_CHECK_TIMEOUT_MS,
        LOCAL_VLLM_API_KEY,
      ),
    );
  }
  for (const endpoint of LOCAL_ENDPOINTS) {
    if (!endpoint.enabled) continue;
    tasks.push(
      checkConnection(
        endpoint.type,
        endpoint.baseUrl,
        LOCAL_HEALTH_CHECK_TIMEOUT_MS,
        endpoint.apiKey,
      ),
    );
  }

  for (const result of await Promise.all(tasks)) {
    const existing = next.get(result.backend);
    if (!existing || (!existing.reachable && result.reachable)) {
      next.set(result.backend, result);
    }
  }
  return next;
}

export const localBackendsProbe = createOnDemandProbe(
  checkAllBackends,
  PROBE_TTL_MS,
);
