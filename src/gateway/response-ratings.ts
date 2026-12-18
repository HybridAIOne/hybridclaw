/**
 * Response ratings attribute feedback to the submitting user, while the rated
 * agent remains subject metadata. Unlike the audit reader, this service knows
 * who performed the action; it does not infer actors from response ownership.
 * HybridAI receives a rating only as the `response.rating` audit event the
 * observability push relays; this module sends nothing to it directly.
 */

import { makeAuditRunId, recordAuditEvent } from '../audit/audit-events.js';
import { createUserActor } from '../identity/actor.js';
import { formatLocalOwnerUserId } from '../identity/agent-id.js';
import {
  clearResponseRating,
  getResponseRatingsForMessages,
  getResponseRatingTarget,
  upsertResponseRating,
} from '../memory/db.js';
import { deviceDataExcludesImprovement } from '../memory/device-data-privacy.js';
import { recordSkillFeedbackForObservation } from '../skills/skills-observation.js';
import type { ResponseRatingValue } from '../types/session.js';

export interface SubmitResponseRatingInput {
  sessionId: string;
  messageId: number;
  operatorUserId: string;
  rating: ResponseRatingValue | null;
  /** Optional free-text note, e.g. the expected answer for a thumbs-down. */
  comment?: string | null;
  /** Surface the rating came from ('web', 'msteams', ...); defaults to 'web'. */
  sourceSurface?: string;
}

export interface SubmitResponseRatingResult {
  sessionId: string;
  messageId: number;
  rating: ResponseRatingValue | null;
  comment: string | null;
}

export class ResponseRatingNotFoundError extends Error {
  constructor() {
    super('Response message was not found.');
    this.name = 'ResponseRatingNotFoundError';
  }
}

/**
 * Applies channel reaction changes (e.g. Teams 👍/👎) to a response rating.
 * Removals only clear the rating when it matches the removed reaction, so a
 * withdrawn 👍 does not wipe a later explicit /thumbs down.
 */
export function applyReactionRatingChanges(input: {
  sessionId: string;
  messageId: number;
  operatorUserId: string;
  addedRatings: ResponseRatingValue[];
  removedRatings: ResponseRatingValue[];
  sourceSurface: string;
}): SubmitResponseRatingResult | null {
  const current =
    getResponseRatingsForMessages({
      sessionId: input.sessionId,
      messageIds: [input.messageId],
      operatorUserId: input.operatorUserId,
    }).get(input.messageId) ?? null;

  let next: ResponseRatingValue | null | undefined;
  let effective = current;
  for (const rating of input.removedRatings) {
    if (effective === rating) {
      next = null;
      effective = null;
    }
  }
  for (const rating of input.addedRatings) {
    next = rating;
    effective = rating;
  }
  if (next === undefined || next === current) return null;

  return submitResponseRating({
    sessionId: input.sessionId,
    messageId: input.messageId,
    operatorUserId: input.operatorUserId,
    rating: next,
    sourceSurface: input.sourceSurface,
  });
}

export function submitResponseRating(
  input: SubmitResponseRatingInput,
): SubmitResponseRatingResult {
  const sessionId = input.sessionId.trim();
  if (!sessionId) throw new Error('Missing `sessionId`.');
  const operatorUserId = input.operatorUserId.trim() || 'web';
  const comment = input.rating ? input.comment?.trim() || null : null;
  const sourceSurface = input.sourceSurface?.trim().toLowerCase() || 'web';
  const target = getResponseRatingTarget({
    sessionId,
    messageId: input.messageId,
  });
  if (!target) {
    throw new ResponseRatingNotFoundError();
  }
  if (target.role !== 'assistant') {
    throw new Error('Only assistant responses can be rated.');
  }

  if (deviceDataExcludesImprovement(target.agent_id)) {
    return {
      sessionId,
      messageId: input.messageId,
      rating: null,
      comment: null,
    };
  }

  if (input.rating) {
    upsertResponseRating({
      sessionId,
      messageId: input.messageId,
      operatorUserId,
      rating: input.rating,
      comment,
      agentId: target.agent_id,
      model: target.model,
      provider: target.provider,
      skillName: target.skill_name,
    });
  } else {
    clearResponseRating({
      sessionId,
      messageId: input.messageId,
      operatorUserId,
    });
  }

  if (input.rating && target.skill_observation_id) {
    const skillFeedbackLabel =
      input.rating === 'up' ? 'thumbs_up' : 'thumbs_down';
    recordSkillFeedbackForObservation({
      observationId: target.skill_observation_id,
      sessionId,
      feedback: `${skillFeedbackLabel} from ${operatorUserId} on ${sourceSurface} response ${input.messageId}${comment ? `: ${comment}` : ''}`,
      sentiment: input.rating === 'up' ? 'positive' : 'negative',
    });
  }

  recordAuditEvent({
    sessionId,
    runId: makeAuditRunId('rating'),
    event: {
      type: 'response.rating',
      actor: createUserActor(formatLocalOwnerUserId(operatorUserId)),
      sessionId,
      messageId: input.messageId,
      agentId: target.agent_id,
      model: target.model,
      provider: target.provider,
      skillName: target.skill_name,
      skillRunId: target.skill_run_id,
      skillObservationId: target.skill_observation_id,
      operatorUserId,
      sourceSurface,
      rating: input.rating,
      comment,
      ratedAt: new Date().toISOString(),
    },
  });

  return {
    sessionId,
    messageId: input.messageId,
    rating: input.rating,
    comment,
  };
}
