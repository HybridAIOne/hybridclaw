/**
 * Named endpoints keep their routing identity and limits separate from wire IDs.
 * Managed MLX requires authenticated discovery on literal loopback; it cannot
 * use generic fallback credentials or fabricate a context window while offline.
 * A missing MLX entry triggers fresh discovery, including after local startup.
 */

import {
  normalizeModelBehavior,
  resolveModelBehavior,
} from '@hybridclaw/shared/model-behavior';
import { DEFAULT_AGENT_ID } from '../agents/agent-types.js';
import {
  LOCAL_DEFAULT_CONTEXT_WINDOW,
  LOCAL_LLAMACPP_BASE_URL,
  LOCAL_LLAMACPP_MODEL_BEHAVIOR,
  LOCAL_LMSTUDIO_BASE_URL,
  LOCAL_LMSTUDIO_MODEL_BEHAVIOR,
  LOCAL_VLLM_API_KEY,
  LOCAL_VLLM_BASE_URL,
  LOCAL_VLLM_MODEL_BEHAVIOR,
} from '../config/config.js';
import { assertMlxEndpoint } from '../inference/mlx-endpoint.js';
import {
  discoverAllLocalModels,
  getLocalModelInfo,
} from './local-discovery.js';
import { resolveLocalEndpointForModel } from './local-endpoints.js';
import type { LocalBackendType, LocalModelBehavior } from './local-types.js';
import { stripProviderPrefix } from './model-names.js';
import type {
  AIProvider,
  ResolvedModelRuntimeCredentials,
  ResolveProviderRuntimeParams,
} from './types.js';

function createLocalOpenAICompatProvider(params: {
  backend: Extract<LocalBackendType, 'llamacpp' | 'lmstudio' | 'vllm' | 'mlx'>;
  baseUrl: () => string;
  apiKey?: () => string;
  modelBehavior?: () => LocalModelBehavior | undefined;
}): AIProvider {
  const {
    backend,
    baseUrl,
    apiKey,
    modelBehavior: backendModelBehavior,
  } = params;
  return {
    id: backend,
    matchesModel(model: string): boolean {
      const normalized = String(model || '').trim();
      if (!normalized) return false;
      if (normalized.toLowerCase().startsWith(`${backend}/`)) return true;
      if (resolveLocalEndpointForModel(normalized, backend)) return true;
      return getLocalModelInfo(normalized)?.backend === backend;
    },
    async resolveRuntimeCredentials(
      runtimeParams: ResolveProviderRuntimeParams,
    ): Promise<ResolvedModelRuntimeCredentials> {
      const selection = resolveLocalEndpointForModel(
        runtimeParams.model,
        backend,
      );
      const endpoint = selection?.endpoint;
      if (backend === 'mlx') {
        if (!endpoint?.apiKey) {
          throw new Error(
            'MLX requires an authenticated named endpoint. Run hybridclaw local setup.',
          );
        }
        assertMlxEndpoint(endpoint.baseUrl);
      }
      const normalizedModel =
        selection?.modelId ?? stripProviderPrefix(runtimeParams.model, backend);
      let modelInfo = getLocalModelInfo(runtimeParams.model);
      if (!modelInfo && endpoint) {
        await discoverAllLocalModels(
          backend === 'mlx' ? { force: true } : undefined,
        );
        modelInfo = getLocalModelInfo(runtimeParams.model);
      }
      if (backend === 'mlx' && modelInfo?.backend !== 'mlx') {
        throw new Error(
          'The selected MLX model is unavailable. Start the local model first.',
        );
      }
      const configuredBehavior = normalizeModelBehavior(
        endpoint?.modelBehavior ||
          modelInfo?.modelBehavior ||
          backendModelBehavior?.(),
      );
      const thinkingFormat =
        configuredBehavior?.thinkingFormat || modelInfo?.thinkingFormat;
      const resolvedBehavior = resolveModelBehavior({
        model: normalizedModel,
        configured: {
          ...(configuredBehavior || {}),
          ...(thinkingFormat ? { thinkingFormat } : {}),
        },
      });
      const agentId =
        String(runtimeParams.agentId || '').trim() || DEFAULT_AGENT_ID;
      return {
        provider: backend,
        model: `${backend}/${normalizedModel}`,
        ...(endpoint ? { routingModel: runtimeParams.model } : {}),
        apiKey: endpoint ? endpoint.apiKey || '' : (apiKey?.() ?? ''),
        baseUrl: (endpoint?.baseUrl ?? baseUrl()).trim().replace(/\/+$/g, ''),
        chatbotId: '',
        enableRag: false,
        requestHeaders: {},
        agentId,
        isLocal: true,
        contextWindow: modelInfo?.contextWindow ?? LOCAL_DEFAULT_CONTEXT_WINDOW,
        ...(backend === 'mlx' ? { maxTokens: modelInfo?.maxTokens } : {}),
        thinkingFormat: resolvedBehavior?.thinkingFormat,
        modelBehavior: resolvedBehavior,
      };
    },
  };
}

export const lmstudioProvider = createLocalOpenAICompatProvider({
  backend: 'lmstudio',
  baseUrl: () => LOCAL_LMSTUDIO_BASE_URL,
  modelBehavior: () => LOCAL_LMSTUDIO_MODEL_BEHAVIOR,
});

export const llamacppProvider = createLocalOpenAICompatProvider({
  backend: 'llamacpp',
  baseUrl: () => LOCAL_LLAMACPP_BASE_URL,
  modelBehavior: () => LOCAL_LLAMACPP_MODEL_BEHAVIOR,
});

export const vllmProvider = createLocalOpenAICompatProvider({
  backend: 'vllm',
  baseUrl: () => LOCAL_VLLM_BASE_URL,
  apiKey: () => LOCAL_VLLM_API_KEY,
  modelBehavior: () => LOCAL_VLLM_MODEL_BEHAVIOR,
});

export const mlxProvider = createLocalOpenAICompatProvider({
  backend: 'mlx',
  baseUrl: () => {
    throw new Error('Configure a named MLX endpoint.');
  },
});
