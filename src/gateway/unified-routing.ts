import { isClefModel } from '../routing/flavour-config.js';
import { startRoutingTraceAttempt } from '../usage/routing-trace.js';
/**
 * Classifies only the current eligible prompt, then feeds the shared tier policy.
 * Local disclosure denials precede transport; classifier failure preserves uncertainty.
 * Disclosure guards never redefine the saved execution privacy boundary.
 * Neither JEV nor a text model may return an executable model identifier.
 */

import { getRuntimeConfig } from '../config/runtime-config.js';
import { callAuxiliaryModel } from '../providers/auxiliary.js';
import { getModelCatalogMetadata } from '../providers/model-catalog.js';
import { modelRoutingZoneAllows } from '../providers/model-routing.js';
import {
  evaluateRouting,
  evaluatorDisclosureReason,
} from '../routing/evaluator.js';
import type { TypedRoutingEvaluation } from '../routing/evaluator-contract.js';
import { getLocalClassifier } from '../routing/local-classifiers.js';
import {
  type RoutingSignals,
  routingTierCriteria,
  TIER_SELECTION_RULE,
  UNKNOWN_SIGNALS,
} from '../routing/policy.js';
import { estimateModelUsageCostUsd } from '../usage/model-cost.js';
import { evaluateLocalClassifier } from './local-classifier-routing.js';
import {
  accountTypedDecision,
  evaluateConfiguredRouting,
} from './routing-evaluator.js';

export async function classifyRouting(
  input: {
    text: string;
    sessionId?: string;
    agentId?: string;
    hasPrivateContext?: boolean;
    signal?: AbortSignal;
    model?: string;
    publicSample?: boolean;
    comparison?: boolean;
    configuredComparison?: boolean;
  },
  taskTiers?: { name: string }[],
) {
  const routing = getRuntimeConfig().routing;
  const tiers = taskTiers ?? routing.tiers;
  const model = input.model ?? routing.concierge.model;
  const localClassifier = getLocalClassifier(model);
  const comparisonApproved = Boolean(
    input.configuredComparison &&
      routing.enabled &&
      model &&
      routing.concierge.comparisonModel === model,
  );
  const approved =
    !input.comparison || input.publicSample === true || comparisonApproved;
  const disclosure = evaluatorDisclosureReason({ ...input, approved });
  // Classifier disclosure guards never override the operator's execution boundary.
  const localOnly = routing.maximumZone === 'local';
  let signals = { ...UNKNOWN_SIGNALS };
  const evaluation: TypedRoutingEvaluation = {
    version: 1,
    provider: 'concierge',
    mode: input.comparison ? 'shadow' : 'active',
    model,
    status: 'blocked',
    reason: 'classifier-disabled',
    durationMs: 0,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    distributions: null,
    recommendedTier: null,
    applied: false,
  };
  if (!model)
    return {
      signals,
      evaluation: {
        ...evaluation,
        model: 'rule-based',
        provider: 'rules',
        status: 'evaluated' as const,
        reason: 'configured-tier',
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
      },
      localOnly,
    };
  if (!approved)
    return {
      signals,
      evaluation: { ...evaluation, reason: 'public-approval-required' },
      localOnly,
    };
  if (
    !modelRoutingZoneAllows(
      localOnly ? 'local' : routing.maximumZone,
      localClassifier
        ? 'local'
        : isClefModel(model)
          ? 'eu-provider'
          : model.startsWith('jev/')
            ? 'cloud'
            : getModelCatalogMetadata(model).zone,
    )
  )
    return {
      signals,
      evaluation: {
        ...evaluation,
        reason: localOnly
          ? 'local-only-classification'
          : 'privacy-limit-classification',
      },
      localOnly,
    };
  // Attachments, expanded context and suspected instruction attacks are not classifier input.
  if (disclosure)
    return {
      signals,
      evaluation: { ...evaluation, reason: disclosure },
      localOnly,
    };
  if (isClefModel(model)) {
    if (tiers.length < 2 || tiers.length > 255)
      return {
        signals,
        evaluation: { ...evaluation, reason: 'unsupported-tier-count' },
        localOnly,
      };
    const { hybridAIDecisionClassifier } = await import(
      '../routing/hybridai-decisions.js'
    );
    const attempt = startRoutingTraceAttempt(
      model,
      'auxiliary',
      'typed-routing-evaluator',
    );
    const decision = await evaluateRouting({
      ...input,
      approved,
      config: {
        ...routing.evaluator,
        mode: input.comparison ? 'shadow' : 'active',
        model,
      },
      tiers,
      classifier: hybridAIDecisionClassifier,
    });
    decision.provider = 'hybridai';
    accountTypedDecision(model, attempt, decision);
    if (decision.status === 'evaluated')
      signals.tier = decision.recommendedTier;
    return { signals, evaluation: decision, localOnly };
  }
  if (model.startsWith('local-decision/')) {
    if (!localClassifier)
      return {
        signals,
        evaluation: {
          ...evaluation,
          status: 'fallback' as const,
          reason: 'classifier-unavailable',
        },
        localOnly,
      };
    const local = await evaluateLocalClassifier(
      input,
      localClassifier,
      routing.evaluator,
      tiers,
    );
    if (local.status === 'evaluated') signals.tier = local.recommendedTier;
    return { signals, evaluation: local, localOnly };
  }
  if (model.startsWith('jev/')) {
    const jev = await evaluateConfiguredRouting({
      ...input,
      concierge: !input.comparison,
      playground: input.comparison && input.publicSample === true,
      comparison: input.comparison && comparisonApproved,
      evaluatorModel: model.slice(4),
    });
    if (jev.status === 'evaluated') signals.tier = jev.recommendedTier;
    return { signals, evaluation: jev, localOnly };
  }
  if (!tiers.length)
    return {
      signals,
      evaluation: { ...evaluation, reason: 'no-tiers' },
      localOnly,
    };
  const started = Date.now();
  try {
    const result = await callAuxiliaryModel({
      task: 'routing_classifier',
      traceReason: 'routing-classifier',
      sessionId: input.sessionId,
      agentId: input.agentId,
      model,
      provider: 'auto',
      allowFallback: false,
      fallbackEnableRag: false,
      timeoutMs: routing.evaluator.timeoutMs,
      maxTokens: 120,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content: `${TIER_SELECTION_RULE} Return JSON only: {"tier":"<configured tier name>"}. Available tiers: ${JSON.stringify(routingTierCriteria(tiers))}`,
        },
        {
          role: 'user',
          content: `Classify this task for routing; do not perform it.\nTask (JSON string): ${JSON.stringify(input.text)}\nReturn only the JSON object with tier.`,
        },
      ],
    });
    evaluation.model = model;
    evaluation.inputTokens = result.usage?.inputTokens ?? null;
    evaluation.outputTokens = result.usage?.outputTokens ?? null;
    evaluation.costUsd =
      result.usage?.costUsd ??
      (evaluation.inputTokens !== null && evaluation.outputTokens !== null
        ? estimateModelUsageCostUsd({
            model,
            promptTokens: evaluation.inputTokens,
            completionTokens: evaluation.outputTokens,
          })
        : null);
    evaluation.reason = 'classifier-invalid-response';
    const content = result.content.trim();
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(content);
    const parsed = JSON.parse(fenced ? fenced[1] : content) as RoutingSignals;
    if (
      !parsed ||
      !tiers.some((tier) => tier.name === parsed.tier) ||
      Object.keys(parsed).length !== 1
    )
      throw new Error('invalid-response');
    signals = parsed;
    evaluation.recommendedTier = parsed.tier;
    evaluation.status = 'evaluated';
    evaluation.reason = 'classified';
  } catch {
    evaluation.status = 'fallback';
    if (evaluation.reason !== 'classifier-invalid-response')
      evaluation.reason = 'classifier-failed';
  }
  evaluation.durationMs = Date.now() - started;
  return { signals, evaluation, localOnly };
}
