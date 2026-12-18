/**
 * `/flavour` — which model family the agent thinks with: `openai`,
 * `anthropic`, `mistral`, or `eu` for an open-weight model hosted in the EU.
 * It sets the agent's own model, so every chat and scheduled task of the
 * agent follows, and leaves the auxiliary model alone. Companion apps read and
 * set it from their settings with `--json`, answered in one line that survives
 * a chat relay (`chatSafeJson`).
 */
import {
  getStoredAgentConfig,
  resolveAgentModel,
  upsertRegisteredAgent,
} from '../agents/agent-registry.js';
import { syncConfiguredAgentInRuntimeConfig } from '../agents/agent-runtime-config.js';
import { HYBRIDAI_MODEL } from '../config/config.js';
import { getRuntimeConfig } from '../config/runtime-config.js';
import { updateSessionModel } from '../memory/sessions.js';
import { refreshAvailableModelCatalogs } from '../providers/model-catalog.js';
import {
  FLAVOUR_ANCHORS,
  FLAVOURS,
  type Flavour,
} from '../routing/flavour-config.js';
import { flavourOf, isFlavourModelOffered } from '../routing/flavours.js';
import type { Session } from '../types/session.js';
import {
  badCommand,
  chatSafeJson,
  plainCommand,
} from './gateway-command-results.js';
import type {
  GatewayCommandRequest,
  GatewayCommandResult,
} from './gateway-types.js';

const USAGE =
  'Usage: `/flavour` shows which models the agent uses, `/flavour set openai|anthropic|mistral|eu` changes it. Add `--json` for a machine-readable answer.';

// The flavours whose model the HybridAI catalog offers; all of them while the
// catalog can't be read, so a missing catalog never locks the choice.
async function availableFlavours(): Promise<Flavour[]> {
  await refreshAvailableModelCatalogs({ includeHybridAI: true });
  return FLAVOURS.filter((flavour) =>
    isFlavourModelOffered(getRuntimeConfig().routing.flavours[flavour].large),
  );
}

async function answer(
  agentId: string,
  json: boolean,
): Promise<GatewayCommandResult> {
  const preference =
    resolveAgentModel(getStoredAgentConfig(agentId)) || HYBRIDAI_MODEL;
  const flavour = flavourOf(preference, agentId);
  const model = flavour
    ? getRuntimeConfig().routing.flavours[flavour].large
    : preference;
  if (json) {
    const available = await availableFlavours();
    return plainCommand(
      chatSafeJson({ version: 1, flavour, model, available }),
    );
  }
  return plainCommand(
    flavour
      ? `The agent uses ${flavour} models (${model}).`
      : `The agent uses ${model}, which isn't one of the flavours. Pick one with \`/flavour set openai|anthropic|mistral|eu\`.`,
  );
}

export async function handleFlavourCommand(
  req: GatewayCommandRequest,
  session: Session,
  agentId: string,
): Promise<GatewayCommandResult> {
  const rest = req.args.slice(1).map(String);
  const json = rest.includes('--json');
  const [sub = 'show', ...operands] = rest.filter((arg) => arg !== '--json');
  const action = sub.toLowerCase();
  if (action === 'show' && operands.length === 0) return answer(agentId, json);
  if (action !== 'set' || operands.length !== 1) {
    return badCommand('Usage', USAGE);
  }
  const flavour = operands[0].toLowerCase() as Flavour;
  if (!FLAVOURS.includes(flavour)) return badCommand('Usage', USAGE);
  if (!(await availableFlavours()).includes(flavour)) {
    return badCommand(
      'Flavour',
      `${getRuntimeConfig().routing.flavours[flavour].large} isn't offered by HybridAI yet, so the agent stays as it is.`,
    );
  }
  upsertRegisteredAgent({
    ...(getStoredAgentConfig(agentId) ?? { id: agentId }),
    model: FLAVOUR_ANCHORS[flavour],
  });
  // A config entry outvotes the stored agent on the next registry sync.
  syncConfiguredAgentInRuntimeConfig(
    agentId,
    { model: FLAVOUR_ANCHORS[flavour] },
    { route: 'gateway.command.flavour.set', source: 'gateway' },
  );
  // This chat follows right away; a model pinned here would otherwise win.
  updateSessionModel(session.id, null);
  return answer(agentId, json);
}
