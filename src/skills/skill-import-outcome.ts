/**
 * A completed chat turn may contain a failed installation. Only a standalone
 * importer invocation and its catalog readback establish the install outcome.
 * This diagnostic evidence never grants permission to run a command.
 */
import { isRecord } from '../utils/type-guards.js';
import { parseClawHubSource } from './clawhub-source.js';

export type SkillImportOutcome = 'verified' | 'failed' | 'unverified';

interface SkillAttempt {
  command: unknown;
  failed: boolean;
  result: string;
}

export function skillImportOutcome(
  attempts: Iterable<SkillAttempt>,
): SkillImportOutcome | undefined {
  const outcomes = new Map<string, SkillImportOutcome>();
  for (const { command, failed, result } of attempts) {
    if (typeof command !== 'string') continue;
    // Leave compound commands and dependency installers to the ordinary tool receipt.
    const match =
      /^hybridclaw\s+skill\s+(?:install|import)\s+(?:'([^'\r\n]+)'|"([^"$`\\\r\n]+)"|([\w./:@%+=-]+))$/.exec(
        command.trim(),
      );
    const source = match?.[1] ?? match?.[2] ?? match?.[3];
    if (!source || source.startsWith('-')) continue;
    let key = source;
    try {
      const parsed = parseClawHubSource(source);
      if (parsed?.owner)
        key = `clawhub/@${parsed.owner.toLowerCase()}/${parsed.slug}`;
    } catch {
      /* Invalid sources still have a recorded attempt. */
    }
    const verified = /^Catalog: [^\r\n]+ \[enabled\]$/m.test(
      result.trimEnd().split('\n').at(-1) || '',
    );
    outcomes.set(key, failed ? 'failed' : verified ? 'verified' : 'unverified');
  }
  if (!outcomes.size) return undefined;
  const states = new Set(outcomes.values());
  return states.size === 1 ? [...states][0] : 'unverified';
}

/** Reconstruct the same evidence for exports written before turn.end carried it. */
export function traceSkillImportOutcome(
  steps: Record<string, unknown>[],
): SkillImportOutcome | undefined {
  const states = new Set<SkillImportOutcome>();
  for (const step of steps) {
    if (
      step.skill_import === 'verified' ||
      step.skill_import === 'failed' ||
      step.skill_import === 'unverified'
    ) {
      states.add(step.skill_import);
      continue;
    }
    const attempts: SkillAttempt[] = [];
    if (!Array.isArray(step.tool_calls) || !Array.isArray(step.observations))
      continue;
    const results = new Map(
      step.observations
        .filter(isRecord)
        .map((row) => [row.source_call_id, row]),
    );
    for (const call of step.tool_calls) {
      if (!isRecord(call) || call.tool_name !== 'bash' || !isRecord(call.input))
        continue;
      const observation = results.get(call.tool_call_id);
      attempts.push({
        command: call.input.command,
        failed: Boolean(observation?.error),
        result: String(observation?.content ?? ''),
      });
    }
    const outcome = skillImportOutcome(attempts);
    if (outcome) states.add(outcome);
  }
  return states.size > 1 ? 'unverified' : [...states][0];
}
