/**
 * A stable model ID identifies each saved flavour across chats and schedules. A per-turn
 * selection never rewrites that preference or a user's model pin.
 */
import { mistral5Size } from '@hybridclaw/shared/provider-wire/mistral';
import { stripHybridAIModelPrefix } from '@hybridclaw/shared/provider-wire/model-names';
import { resolveModelProvider } from '../providers/factory.js';
import { getDiscoveredHybridAIModelNames } from '../providers/hybridai-discovery.js';

import {
  EU_BACKUP,
  FLAVOUR_ANCHORS,
  FLAVOUR_MODELS,
  FLAVOURS,
  type Flavour,
} from './flavour-config.js';

export { FLAVOUR_MODELS } from './flavour-config.js';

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
        name === key(FLAVOUR_ANCHORS[flavour]) ||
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

export function flavourCandidates(flavour: Flavour, model: string): string[] {
  const size = flavour === 'eu' ? mistral5Size(model) : null;
  return (size ? [model, EU_BACKUP[size]] : [model]).filter(
    isFlavourModelOffered,
  );
}
