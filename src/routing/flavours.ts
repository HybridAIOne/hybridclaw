/**
 * A flavour identifies an agent's pair of HybridAI models. Its full model
 * remains the stored preference across chats and schedules. A per-turn
 * selection never rewrites that preference or a user's model pin.
 */
import { stripHybridAIModelPrefix } from '@hybridclaw/shared/provider-wire/model-names';
import { resolveModelProvider } from '../providers/factory.js';
import { getDiscoveredHybridAIModelNames } from '../providers/hybridai-discovery.js';

export const FLAVOUR_MODELS = {
  openai: { small: 'hybridai/gpt-6-luna', large: 'hybridai/gpt-6.1-sol' },
  anthropic: {
    small: 'hybridai/anthropic/claude-haiku-5-5',
    large: 'hybridai/anthropic/claude-opus-5-5',
  },
  mistral: {
    small: 'hybridai/mistral/mistral-small-latest',
    large: 'hybridai/mistral/mistral-large-latest',
  },
  eu: {
    small: 'hybridai/mistral/mistral-small-2603',
    large: 'hybridai/melious/glm-5.3-flash',
  },
} as const;

export type Flavour = keyof typeof FLAVOUR_MODELS;
export const FLAVOURS = Object.keys(FLAVOUR_MODELS) as Flavour[];
const key = (model: string) => stripHybridAIModelPrefix(model).toLowerCase();

export function flavourOf(model: string, agentId: string): Flavour | null {
  if (
    !model.toLowerCase().startsWith('hybridai/') &&
    (model.includes('/') || resolveModelProvider(model) !== 'hybridai')
  )
    return null;
  const name = key(model);
  return (
    FLAVOURS.find((flavour) => {
      const pair = FLAVOUR_MODELS[flavour];
      // Managed Hy also has saved Luna and Haiku presets. A direct provider
      // route (e.g. anthropic/...) must never become a HybridAI route.
      return (
        name === key(pair.large) ||
        (agentId === 'hy' &&
          (flavour === 'openai' || flavour === 'anthropic') &&
          name === key(pair.small))
      );
    }) ?? null
  );
}

export function isFlavourModelOffered(model: string): boolean {
  const offered = getDiscoveredHybridAIModelNames();
  return !offered.length || offered.some((id) => key(id) === key(model));
}
