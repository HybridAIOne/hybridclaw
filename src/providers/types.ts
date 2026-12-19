import type {
  ModelBehavior,
  ModelThinkingFormat,
} from '@hybridclaw/contracts/agent-io';
import type { RuntimeProviderId } from './provider-ids.js';

export type { RuntimeProviderId } from './provider-ids.js';

export interface ResolvedModelRuntimeCredentials {
  provider: RuntimeProviderId;
  providerMethod?: string;
  /** Gateway selection when the transport model would lose the endpoint name. */
  routingModel?: string;
  model?: string;
  apiKey: string;
  baseUrl: string;
  chatbotId: string;
  enableRag: boolean;
  requestHeaders: Record<string, string>;
  agentId: string;
  accountId?: string;
  isLocal?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  thinkingFormat?: ModelThinkingFormat;
  modelBehavior?: ModelBehavior;
}

export interface ResolveProviderRuntimeParams {
  model: string;
  chatbotId?: string;
  enableRag?: boolean;
  agentId?: string;
}

export interface AIProvider {
  readonly id: RuntimeProviderId;
  matchesModel(model: string): boolean;
  resolveRuntimeCredentials(
    params: ResolveProviderRuntimeParams,
  ): Promise<ResolvedModelRuntimeCredentials>;
}
