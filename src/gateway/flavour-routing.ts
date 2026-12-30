/**
 * Resolves flavour and scheduled task routes before the worker gets its context.
 * Operator ladders and pins take precedence. With a flavour pair, uncertainty
 * keeps the full model. Execution and retries belong to the caller.
 */
import { feedEditionKey } from '@hybridclaw/shared/app-data-chat';
import { findAgentBudgetHardStop } from '../board/budget-chip.js';
import { getRuntimeConfig } from '../config/runtime-config.js';
import {
  discoverHybridAIModels,
  hyUsesFreeModel,
} from '../providers/hybridai-discovery.js';
import { getModelCatalogMetadata } from '../providers/model-catalog.js';
import {
  modelRoutingZoneAllows,
  resolveLadder,
} from '../providers/model-routing.js';
import { flavourCandidates, flavourOf } from '../routing/flavours.js';
import { selectRoutingPolicy } from '../routing/policy.js';
import { isConfidentialRedactionEnabled } from '../security/confidential-runtime.js';
import { recordRoutingEvaluation } from '../usage/routing-trace.js';
import { classifyRouting } from './unified-routing.js';

// Hidden app chats have fixed jobs. Send only the work being requested, not
// previous headlines, dismissed ideas, or the app's output-format instructions.
function appRoutingTask(sessionKey: string, text: string): string {
  if (sessionKey.startsWith('ideas-') && text.startsWith('[Hy app: Ideas] '))
    return 'Gather relevant recent activity and suggest five practical things to help with. Read only.';
  if (!text.startsWith('[Hy app: Daily] ')) return text;
  if (sessionKey.endsWith('-ideas') && feedEditionKey(sessionKey.slice(0, -6)))
    return 'Suggest a few short reading briefs based on known interests.';
  if (!feedEditionKey(sessionKey)) return text;
  // Both clients quote the user-authored brief in the edition preamble.
  const brief =
    /^\[Hy app: Daily\] [^"\n]*? My brief: "([^"\n]{1,1000})"\./.exec(
      text,
    )?.[1];
  return brief
    ? `Research and write a personal reading edition for this brief: ${brief}`
    : text;
}

interface TaskRoutingInput {
  model: string;
  agentId: string;
  sessionId: string;
  sessionKey: string;
  text: string;
  pinned: boolean;
  /** A saved task running at its time, not started by an event. */
  scheduled?: boolean;
  hasPrivateContext?: boolean;
  signal?: AbortSignal;
}

export async function resolveFlavourRoute(input: TaskRoutingInput) {
  const routing = getRuntimeConfig().routing;
  if (input.pinned || routing.enabled || routing.tiers.length) return null;
  const flavour = flavourOf(input.model, input.agentId);
  if (!flavour || findAgentBudgetHardStop(input.agentId)) return null;
  const { small, large, classifier } = routing.flavours[flavour];
  await discoverHybridAIModels();
  const tiers = [
    { name: 'small', models: flavourCandidates(flavour, small) },
    {
      name: 'large',
      models: flavour === 'eu' ? flavourCandidates(flavour, large) : [large],
    },
  ];
  const routine = tiers[0].models[0];
  const full = tiers[1].models[0];
  // Let the service enforce its wallet policy at execution. If both rungs
  // would run on the free model, a classifier would spend another free call.
  const canChoose =
    routine &&
    full &&
    routine !== full &&
    !(input.agentId === 'hy' && hyUsesFreeModel(full));
  // Hy's OpenAI schedules start on the small model (owner call, 2026-12-28):
  // they were most of its large-model spend, and a failed run still escalates.
  const startsSmall =
    canChoose &&
    input.scheduled &&
    input.agentId === 'hy' &&
    flavour === 'openai';
  const modelZones = Object.fromEntries(
    tiers.flatMap((tier) =>
      tier.models.map((id) => [id, getModelCatalogMetadata(id).zone]),
    ),
  );
  const classifies = canChoose && !startsSmall;
  const result = classifies
    ? await classifyRouting(
        {
          ...input,
          hasPrivateContext:
            input.hasPrivateContext || isConfidentialRedactionEnabled(),
          model: classifier === 'small' ? routine : classifier,
          text: appRoutingTask(input.sessionKey, input.text),
        },
        tiers,
      )
    : null;
  const ladder = resolveLadder(
    { ...routing, enabled: true, tiers, defaultStart: 'large' },
    {
      startTier: startsSmall ? 'small' : (result?.signals.tier ?? 'large'),
      maximumZone: routing.maximumZone,
      modelZones,
    },
  );
  if (result)
    recordRoutingEvaluation({
      ...result.evaluation,
      selectedModel: ladder.tiers[ladder.startIndex]?.models[0] ?? null,
      applied: result.evaluation.status === 'evaluated' && !ladder.exhausted,
    });
  return ladder;
}

// Schedules execute outside gateway chat. Apply the same configured classifier
// and privacy policy to the saved task before building its worker context.
export async function resolveScheduledRoute(input: TaskRoutingInput) {
  const config = getRuntimeConfig().routing;
  if (!config.enabled) return resolveFlavourRoute(input);
  if (findAgentBudgetHardStop(input.agentId)) return null;
  if (input.pinned) {
    const zone = getModelCatalogMetadata(input.model).zone;
    if (!modelRoutingZoneAllows(config.maximumZone, zone))
      throw new Error(
        'The scheduled model is outside the configured routing privacy limit.',
      );
    return null;
  }
  const decision = await classifyRouting({
    text: appRoutingTask(input.sessionKey, input.text),
    agentId: input.agentId,
    sessionId: input.sessionId,
    hasPrivateContext: isConfidentialRedactionEnabled(),
  });
  const { ladder } = selectRoutingPolicy({
    config,
    ...decision,
    metadata: getModelCatalogMetadata,
  });
  recordRoutingEvaluation({
    ...decision.evaluation,
    selectedModel: ladder.tiers[ladder.startIndex]?.models[0] ?? null,
    applied: !ladder.exhausted && decision.evaluation.status === 'evaluated',
  });
  return ladder;
}
