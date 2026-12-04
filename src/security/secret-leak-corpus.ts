import { escapeRegExp } from '@hybridclaw/shared/regex';
import type {
  ConfidentialRule,
  ConfidentialRuleSet,
} from './confidential-rules.js';
import { normalizeSecretSessionId } from './secret-normalization.js';

const MIN_TRACKED_SECRET_LENGTH = 4;
const MAX_RULES_PER_SESSION = 100;
const MAX_TRACKED_SESSIONS = 1000;

type SessionResolvedSecrets = {
  nextRuleId: number;
  rules: ConfidentialRule[];
  touchedAt: number;
};

const resolvedSecretRulesBySession = new Map<string, SessionResolvedSecrets>();

function evictOldestSessionIfNeeded(): void {
  if (resolvedSecretRulesBySession.size <= MAX_TRACKED_SESSIONS) return;
  let oldestSessionId: string | null = null;
  let oldestTouchedAt = Number.POSITIVE_INFINITY;
  for (const [sessionId, state] of resolvedSecretRulesBySession) {
    if (state.touchedAt >= oldestTouchedAt) continue;
    oldestSessionId = sessionId;
    oldestTouchedAt = state.touchedAt;
  }
  if (oldestSessionId) resolvedSecretRulesBySession.delete(oldestSessionId);
}

export function rememberResolvedSecretForLeakScan(params: {
  sessionId: string;
  secretId: string;
  value: string;
  ttlMs?: number;
}): void {
  const value = params.value.trim();
  if (value.length < MIN_TRACKED_SECRET_LENGTH) return;
  const sessionId = normalizeSecretSessionId(params.sessionId);
  const current = resolvedSecretRulesBySession.get(sessionId) || {
    nextRuleId: 1,
    rules: [],
    touchedAt: 0,
  };
  current.touchedAt = Date.now();
  if (current.rules.some((rule) => rule.literal === value)) {
    resolvedSecretRulesBySession.set(sessionId, current);
    evictOldestSessionIfNeeded();
    return;
  }
  if (current.rules.length >= MAX_RULES_PER_SESSION) current.rules.shift();
  const rule: ConfidentialRule = {
    id: `runtime_secret_${current.nextRuleId}`,
    kind: 'keyword',
    label: `resolved secret ${params.secretId}`,
    sensitivity: 'critical',
    literal: value,
    literalAliases: [],
    // No word-boundary lookarounds: a secret is a leak inside `?token=S`,
    // `S_x` or `xS` too (fail closed, owner call 2026-12-04; a short secret
    // may also match inside a longer word).
    regex: new RegExp(escapeRegExp(value)),
    caseInsensitive: false,
  };
  current.rules.push(rule);
  if (params.ttlMs !== undefined) {
    setTimeout(() => {
      const state = resolvedSecretRulesBySession.get(sessionId);
      if (state !== current) return;
      state.rules = state.rules.filter((candidate) => candidate !== rule);
      if (state.rules.length === 0)
        resolvedSecretRulesBySession.delete(sessionId);
    }, params.ttlMs).unref();
  }
  current.nextRuleId += 1;
  resolvedSecretRulesBySession.set(sessionId, current);
  evictOldestSessionIfNeeded();
}

export function withResolvedSecretLeakRules(
  sessionId: string,
  ruleSet: ConfidentialRuleSet,
): ConfidentialRuleSet {
  const state = resolvedSecretRulesBySession.get(
    normalizeSecretSessionId(sessionId),
  );
  const rules = state?.rules;
  if (!rules || rules.length === 0) return ruleSet;
  return {
    rules: [...ruleSet.rules, ...rules],
    sourcePath: ruleSet.sourcePath,
  };
}
