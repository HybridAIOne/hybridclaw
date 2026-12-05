/**
 * Tool decisions and outcomes share the redacted durable audit boundary.
 * Learning observations preserve would-be approvals without claiming human
 * consent. Unlike approval policy, this module records decisions, never grants
 * permission or controls whether an action executes.
 */

import { truncateInline } from '@hybridclaw/shared/text';
import { getRuntimeConfig } from '../config/runtime-config.js';
import { logger } from '../logger.js';
import { logStructuredAuditEvent } from '../memory/audit.js';
import {
  redactHighEntropyStrings,
  redactSecretsDeep,
  URL_SECRET_QUERY_PARAM_RE,
} from '../security/redact.js';
import { skillImportOutcome } from '../skills/skill-import-outcome.js';
import type { ToolExecution } from '../types/execution.js';
import {
  type AuditEventPayload,
  appendAuditEvent,
  createAuditRunId,
  parseAuditPayload,
} from './audit-trail.js';

export interface RecordAuditEventInput {
  sessionId: string;
  runId: string;
  event: AuditEventPayload;
  parentRunId?: string;
}

export function makeAuditRunId(prefix = 'run'): string {
  return createAuditRunId(prefix);
}

export function recordAuditEvent(input: RecordAuditEventInput): void {
  recordAuditEventStrict(input).catch((err) => {
    logger.warn(
      {
        sessionId: input.sessionId,
        runId: input.runId,
        eventType: input.event.type,
        err,
      },
      'Failed to persist structured audit event',
    );
  });
}

// Mirrors to SQLite only after the wire line is durable, so the table never
// holds a record the hash chain lost.
export async function recordAuditEventStrict(
  input: RecordAuditEventInput,
): Promise<void> {
  const record = await appendAuditEvent(input);
  logStructuredAuditEvent(record);
}

function summarizeToolResult(text: string): string {
  return truncateInline(text, 280);
}

function redactToolResult(text: string): string {
  return redactHighEntropyStrings(
    String(redactSecretsDeep(text)).replace(
      URL_SECRET_QUERY_PARAM_RE,
      '$1***REDACTED***',
    ),
  );
}

type ApprovalTier = NonNullable<ToolExecution['approvalTier']>;
type ApprovalDecision = NonNullable<ToolExecution['approvalDecision']>;
type EscalationRoute = NonNullable<ToolExecution['escalationRoute']>;

function resolveAutonomyEscalationRoute(params: {
  decision: ApprovalDecision;
  tier: ApprovalTier;
  blocked: boolean;
}): EscalationRoute {
  if (params.blocked || params.decision === 'denied') return 'policy_denial';
  if (params.decision === 'required') return 'approval_request';
  if (params.tier === 'yellow' && params.decision === 'implicit') {
    return 'implicit_notice';
  }
  return 'none';
}

const SENSITIVE_ARG_KEY_RE =
  /(pass(word)?|secret|token|api[_-]?key|authorization|cookie|credential|session)/i;

function sanitizeAuditArguments(toolName: string, value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeAuditArguments(toolName, entry));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_ARG_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
      continue;
    }
    if (toolName === 'browser_type' && key === 'text') {
      out[key] = '[REDACTED]';
      continue;
    }
    out[key] = sanitizeAuditArguments(toolName, raw);
  }
  return out;
}

export const RECIPIENT_KEYS = ['to', 'cc', 'bcc', 'recipients', 'toRecipients'];

// The domains of the addresses under `keys`, as "@aa.com": the audit redacts
// the addresses themselves, and a receipt still says where a mail went, and
// who sent the email that proved it (`proof`'s `from`).
export function addressDomains(
  args: Record<string, unknown>,
  keys: readonly string[],
): string[] {
  const domains = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      for (const match of value.matchAll(
        /[^\s@<>,;"']+@([a-z0-9.-]+\.[a-z]{2,})/gi,
      )) {
        domains.add(`@${match[1].toLowerCase()}`);
      }
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value && typeof value === 'object') {
      Object.values(value as Record<string, unknown>).forEach(visit);
    }
  };
  for (const key of keys) visit(args[key]);
  return [...domains].slice(0, 10);
}

/** A turn's tool use for its `turn.end` event, so readers need not scan tool events. */
export function turnToolSummary(
  tools: readonly (Pick<ToolExecution, 'name' | 'isError' | 'blocked'> &
    Partial<Pick<ToolExecution, 'arguments' | 'result'>>)[],
) {
  const skillOutcome = skillImportOutcome(
    tools.flatMap((tool) =>
      tool.name === 'bash' && tool.arguments
        ? [
            {
              command: parseAuditPayload(tool.arguments).command,
              failed: tool.isError === true || tool.blocked === true,
              result: tool.result || '',
            },
          ]
        : [],
    ),
  );
  return {
    ...(skillOutcome ? { skillImportOutcome: skillOutcome } : {}),
    toolCalls: tools.length,
    failedToolCalls: tools.filter(
      (tool) => tool.isError === true || tool.blocked === true,
    ).length,
    toolNames: [...new Set(tools.map((tool) => tool.name))],
  };
}

export function emitToolExecutionAuditEvents(input: {
  sessionId: string;
  runId: string;
  toolExecutions: ToolExecution[];
}): void {
  const { sessionId, runId, toolExecutions } = input;
  const toolResultsConfig = getRuntimeConfig().audit?.toolResults;
  toolExecutions.forEach((execution, index) => {
    const toolCallId = `${runId}:tool:${index + 1}`;
    const effectiveTier = execution.approvalTier || 'green';
    const effectiveBaseTier =
      execution.approvalBaseTier || execution.approvalTier || 'green';
    const effectiveDecision = execution.approvalDecision || 'auto';
    const effectiveEscalationRoute =
      execution.escalationRoute ||
      resolveAutonomyEscalationRoute({
        decision: effectiveDecision,
        tier: effectiveTier,
        blocked: Boolean(execution.blocked),
      });
    const effectiveReason =
      execution.approvalReason ||
      execution.blockedReason ||
      (effectiveDecision === 'auto'
        ? 'allowed'
        : `approval:${effectiveDecision}`);
    const argumentsObject = parseAuditPayload(execution.arguments || '{}');
    const auditArguments = sanitizeAuditArguments(
      execution.name,
      argumentsObject,
    );
    const recipients = addressDomains(argumentsObject, RECIPIENT_KEYS);
    const senders =
      execution.name === 'proof'
        ? addressDomains(argumentsObject, ['from'])
        : [];
    const anomaly = execution.anomaly
      ? {
          score: execution.anomaly.score,
          reason: execution.anomaly.reason,
          threshold: execution.anomaly.threshold,
          status: execution.anomaly.status,
          model: execution.anomaly.model,
          trajectoryCount: execution.anomaly.trajectoryCount,
          tuple: execution.anomaly.tuple,
          traceJudge: execution.anomaly.traceJudge || null,
        }
      : {
          score: 0,
          reason: 'behavior anomaly reranker not evaluated',
          threshold: null,
          status: 'abstained',
          model: 'order2_markov_frequency_v1',
          trajectoryCount: 0,
          tuple: null,
        };

    recordAuditEvent({
      sessionId,
      runId,
      event: {
        type: 'tool.call',
        toolCallId,
        toolName: execution.name,
        arguments: auditArguments,
        ...(execution.approvalObservation
          ? { approvalObservation: execution.approvalObservation }
          : {}),
        ...(recipients.length > 0 ? { recipientDomains: recipients } : {}),
        ...(senders.length > 0 ? { senderDomains: senders } : {}),
        anomaly,
      },
    });

    if (execution.approvalObservation) {
      recordAuditEvent({
        sessionId,
        runId,
        event: {
          type: 'approval.observed',
          toolCallId,
          toolName: execution.name,
          action: execution.approvalActionKey || `tool:${execution.name}`,
          mode: 'learning',
          wouldDecision: execution.approvalObservation.decision,
          tier: execution.approvalObservation.tier,
          pinned: execution.approvalObservation.pinned,
          reason: execution.approvalObservation.reason,
          arguments: auditArguments,
          actualDecision: effectiveDecision,
          outcome: execution.blocked
            ? 'blocked'
            : execution.isError
              ? 'error'
              : 'succeeded',
        },
      });
    }

    recordAuditEvent({
      sessionId,
      runId,
      event: {
        type: 'authorization.check',
        action: `tool:${execution.name}`,
        resource: 'container.sandbox',
        allowed: !execution.blocked,
        reason: effectiveReason,
        anomaly,
      },
    });

    recordAuditEvent({
      sessionId,
      runId,
      event: {
        type: 'autonomy.decision',
        toolCallId,
        action: execution.approvalActionKey || `tool:${execution.name}`,
        autonomyLevel: execution.autonomyLevel || 'full-autonomous',
        stakes: execution.stakes || 'low',
        escalationRoute: effectiveEscalationRoute,
        approvalTier: effectiveTier,
        approvalBaseTier: effectiveBaseTier,
        approvalDecision: effectiveDecision,
        ...(typeof execution.writeIntent === 'boolean'
          ? { writeIntent: execution.writeIntent }
          : {}),
        reason: effectiveReason,
        anomaly,
      },
    });

    if (effectiveEscalationRoute !== 'none') {
      recordAuditEvent({
        sessionId,
        runId,
        event: {
          type: 'escalation.decision',
          toolCallId,
          action: execution.approvalActionKey || `tool:${execution.name}`,
          proposedAction:
            execution.approvalIntent ||
            execution.approvalActionKey ||
            `tool:${execution.name}`,
          escalationRoute: effectiveEscalationRoute,
          target: execution.escalationTarget || null,
          stakes: execution.stakes || 'low',
          classifier: execution.stakesScore?.classifier || null,
          classifierReasoning: execution.stakesScore?.reasons || [],
          approvalDecision: effectiveDecision,
          reason: effectiveReason,
          anomaly,
        },
      });
    }

    const isRedApprovalAction =
      execution.approvalTier === 'red' || execution.approvalBaseTier === 'red';
    const decision = execution.approvalDecision;
    const hasExplicitApprovalFlow =
      decision === 'required' ||
      decision === 'denied' ||
      decision === 'approved_once' ||
      decision === 'approved_session' ||
      decision === 'approved_agent' ||
      decision === 'approved_all' ||
      decision === 'approved_fullauto';
    if (isRedApprovalAction || hasExplicitApprovalFlow) {
      const description =
        execution.approvalReason ||
        execution.blockedReason ||
        `Approval flow for tool ${execution.name}`;
      if (decision === 'required' || decision === 'denied') {
        recordAuditEvent({
          sessionId,
          runId,
          event: {
            type: 'approval.request',
            toolCallId,
            action: execution.approvalActionKey || `tool:${execution.name}`,
            description,
            policyName: 'trusted-agent',
            anomaly,
          },
        });
      }

      const approved =
        decision === 'approved_once' ||
        decision === 'approved_session' ||
        decision === 'approved_agent' ||
        decision === 'approved_all' ||
        decision === 'approved_fullauto' ||
        decision === 'promoted';
      const pending = decision === 'required';
      if (decision && decision !== 'auto' && decision !== 'implicit') {
        recordAuditEvent({
          sessionId,
          runId,
          event: {
            type: 'approval.response',
            toolCallId,
            action: execution.approvalActionKey || `tool:${execution.name}`,
            description: pending
              ? `${description} (pending user response)`
              : description,
            approved,
            approvedBy: pending
              ? 'pending-user-response'
              : decision === 'approved_fullauto'
                ? 'fullauto'
                : approved
                  ? 'local-user'
                  : 'policy-engine',
            method:
              decision === 'approved_fullauto'
                ? 'automatic'
                : pending || approved
                  ? 'prompt'
                  : 'policy',
            policyName: 'trusted-agent',
            anomaly,
          },
        });
      }
    } else if (execution.blocked) {
      recordAuditEvent({
        sessionId,
        runId,
        event: {
          type: 'approval.request',
          toolCallId,
          action: `tool:${execution.name}`,
          description: execution.blockedReason || 'Blocked by security policy',
          anomaly,
        },
      });
      recordAuditEvent({
        sessionId,
        runId,
        event: {
          type: 'approval.response',
          toolCallId,
          action: `tool:${execution.name}`,
          description: execution.blockedReason || 'Blocked by security policy',
          approved: false,
          approvedBy: 'policy-engine',
          method: 'policy',
          policyName: 'security-hook',
          anomaly,
        },
      });
    }

    const result = redactToolResult(execution.result || '');
    recordAuditEvent({
      sessionId,
      runId,
      event: {
        type: 'tool.result',
        toolCallId,
        toolName: execution.name,
        isError: Boolean(execution.isError),
        ...(execution.isError && execution.errorCode
          ? { errorCode: execution.errorCode }
          : {}),
        blocked: Boolean(execution.blocked),
        // Same redacted text as the preview: the summary is hash-chained too.
        resultSummary: summarizeToolResult(result),
        resultPreview: truncateInline(
          result,
          toolResultsConfig?.maxChars ?? 4_000,
        ),
        // Results can hold mail and documents: full copies only on opt-in.
        ...(toolResultsConfig?.mode === 'full' ? { resultFull: result } : {}),
        durationMs: execution.durationMs,
        anomaly,
      },
    });
  });
}
