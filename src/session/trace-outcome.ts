/**
 * Exported task outcomes distinguish a turn ending from evidence of a change.
 * An importer needs a catalog readback; legacy tool rows supply the evidence
 * when the gateway did not record an outcome on turn.end.
 */
import { traceSkillImportOutcome } from '../skills/skill-import-outcome.js';
import { isRecord } from '../utils/type-guards.js';

function detectCommittedOutcomeFromSteps(
  steps: Array<Record<string, unknown>>,
): Partial<Record<string, unknown>> {
  for (const step of steps) {
    if (step.role !== 'agent') continue;
    const toolCalls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    const observations = Array.isArray(step.observations)
      ? step.observations
      : [];
    for (const toolCall of toolCalls) {
      if (!isRecord(toolCall) || toolCall.tool_name !== 'bash') continue;
      const input = isRecord(toolCall.input) ? toolCall.input : {};
      const command = typeof input.command === 'string' ? input.command : '';
      if (!command.includes('git commit')) continue;
      const toolCallId =
        typeof toolCall.tool_call_id === 'string' ? toolCall.tool_call_id : '';
      const observation = observations.find((entry) => {
        return isRecord(entry) && entry.source_call_id === toolCallId;
      });
      const content =
        isRecord(observation) && typeof observation.content === 'string'
          ? observation.content
          : '';
      const shaMatch =
        /\[[\w/.-]+(?:\s+\(root-commit\))?\s+([a-f0-9]{7,40})\]/i.exec(content);
      if (!shaMatch?.[1]) continue;
      const messageMatch = /\[[^\]]+\]\s+(.+?)(?:\n|$)/.exec(content);
      return {
        success: true,
        committed: true,
        commit_sha: shaMatch[1],
        description: messageMatch?.[1]?.trim() || undefined,
      };
    }
  }
  return {};
}

export function buildTraceOutcome(
  steps: Record<string, unknown>[],
  traceData: { completedTurns: number; errorTurns: number },
): Record<string, unknown> {
  const skillOutcome = traceSkillImportOutcome(steps);
  const completed =
    steps.length > 0 &&
    (traceData.errorTurns === 0 ||
      (traceData.completedTurns > 0 &&
        traceData.completedTurns >= traceData.errorTurns));
  const result = {
    success: completed,
    signal_source: 'deterministic',
    signal_confidence: 'derived',
    description:
      traceData.errorTurns > 0
        ? `Exported ${traceData.completedTurns} completed turns and ${traceData.errorTurns} failed turn(s).`
        : `Exported ${traceData.completedTurns || Math.max(0, Math.floor(steps.length / 2))} completed turn(s).`,
    ...detectCommittedOutcomeFromSteps(steps),
  };
  if (!skillOutcome) return result;
  return {
    ...result,
    skill_import: skillOutcome,
    ...(skillOutcome === 'verified'
      ? {}
      : { success: false, description: `Skill installation ${skillOutcome}.` }),
  };
}
