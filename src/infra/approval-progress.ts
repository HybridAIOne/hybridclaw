/**
 * Shared host/container IPC approval decoder. Retains the pending call's review
 * facts for the authenticated client; never logs them or changes grant scope.
 * Review arguments are projected at the producer, separately from diagnostic prose.
 */
import { OrderReviewSchema } from '@hybridclaw/contracts/agent-io';
import { parseApprovalRule } from '@hybridclaw/shared/approval-rules';
import { parseBoostPrompt } from '@hybridclaw/shared/boost-offer';
import { redactCredentialSecrets } from '../security/redact.js';
import {
  normalizeEscalationTarget,
  type PendingApproval,
} from '../types/execution.js';

const APPROVAL_RE = /^\[approval\]\s+([A-Za-z0-9+/=]+)$/;

export function parseApprovalProgress(line: string): PendingApproval | null {
  const match = line.match(APPROVAL_RE);
  if (!match) return null;
  try {
    const raw = Buffer.from(match[1], 'base64').toString('utf-8');
    const parsed = JSON.parse(raw) as Partial<PendingApproval> & {
      escalationTarget?: unknown;
    };
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.approvalId !== 'string' ||
      typeof parsed.prompt !== 'string' ||
      typeof parsed.intent !== 'string' ||
      typeof parsed.reason !== 'string'
    ) {
      return null;
    }
    const escalationTarget = normalizeEscalationTarget(parsed.escalationTarget);
    const boost = parseBoostPrompt(parsed.boost);
    const rule = parseApprovalRule(parsed.rule);
    return {
      approvalId: parsed.approvalId,
      prompt: redactCredentialSecrets(parsed.prompt),
      intent: redactCredentialSecrets(parsed.intent),
      reason: redactCredentialSecrets(parsed.reason),
      ...(parsed.approvalTier === 'green' ||
      parsed.approvalTier === 'yellow' ||
      parsed.approvalTier === 'red'
        ? { approvalTier: parsed.approvalTier }
        : {}),
      ...(typeof parsed.toolName === 'string'
        ? { toolName: parsed.toolName }
        : {}),
      ...(typeof parsed.commandPreview === 'string'
        ? { commandPreview: redactCredentialSecrets(parsed.commandPreview) }
        : {}),
      ...(typeof parsed.reviewArguments === 'string' &&
      Buffer.byteLength(parsed.reviewArguments, 'utf8') <= 262_144
        ? { reviewArguments: parsed.reviewArguments }
        : {}),
      ...(OrderReviewSchema.check(parsed.orderReview)
        ? { orderReview: parsed.orderReview }
        : {}),
      allowSession: parsed.allowSession === true,
      allowAgent: parsed.allowAgent === true,
      allowAll: parsed.allowAll === true,
      expiresAt:
        typeof parsed.expiresAt === 'number' &&
        Number.isFinite(parsed.expiresAt)
          ? parsed.expiresAt
          : null,
      ...(rule ? { rule } : {}),
      ...(escalationTarget ? { escalationTarget } : {}),
      ...(boost ? { boost } : {}),
    };
  } catch {
    return null;
  }
}
