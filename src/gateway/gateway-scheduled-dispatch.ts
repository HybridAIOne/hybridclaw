/**
 * Scheduled runs fail when their delivery target fails. Web conversations are
 * durable targets and reuse the runner's stored message. Execution and delivery
 * settle independently; completed editions never redispatch. Channel transports
 * retain their active-hours policy. This dispatcher does not own scheduling.
 */

import type { ProactiveDeliveryOutcome } from '../channels/channel-descriptor.js';
import { resolveDefaultAgentId } from '../config/runtime-config.js';
import { logger } from '../logger.js';
import { getJob } from '../memory/jobs.js';
import { outOfCredit, outOfCreditNotice } from '../scheduler/out-of-credit.js';
import {
  readRoutineEdition,
  saveEdition,
} from '../scheduler/routine-editions.js';
import { ScheduledDeliveryLifecycle } from '../scheduler/scheduled-delivery-lifecycle.js';
import type { SchedulerDispatchRequest } from '../scheduler/scheduler.js';
import { noteTaskRun } from '../scheduler/task-runs.js';
import {
  isGatewayReadOnly,
  requireGatewayWrites,
} from '../security/dispatch-mode.js';
import type { ArtifactMetadata } from '../types/execution.js';
import type { ProactiveMessagePayload } from './fullauto-runtime.js';
import { runGatewayScheduledTask } from './gateway-scheduled-task-service.js';
import { isHeartbeatOkText } from './proactive-delivery.js';
import { routineFailureReason } from './routine-notices.js';
import {
  agentMainChatForWebTarget,
  deliverWebScheduledMessage,
  mainChatForWebTask,
} from './web-scheduled-delivery.js';

interface ScheduledDeliveryDependencies {
  deliverProactiveMessage: (
    channelId: string,
    text: string,
    source: string,
    artifacts?: ArtifactMetadata[],
  ) => Promise<ProactiveDeliveryOutcome>;
  deliverWebhookMessage: (
    url: string,
    text: string,
    source: string,
    artifacts?: ArtifactMetadata[],
  ) => Promise<void>;
  resolveLastUsedDeliverableChannelId: () => string | null;
}

export async function runScheduledTask(
  request: SchedulerDispatchRequest,
  {
    deliverProactiveMessage,
    deliverWebhookMessage,
    resolveLastUsedDeliverableChannelId,
  }: ScheduledDeliveryDependencies,
): Promise<void> {
  requireGatewayWrites();
  const sourceLabel =
    request.source === 'scheduled-task'
      ? `schedule:${request.resultSourceTaskId ?? request.taskId ?? 'unknown'}`
      : `schedule-job:${request.jobId ?? 'unknown'}`;
  const resolvedDeliveryChannelId =
    request.delivery.kind === 'channel'
      ? request.delivery.channelId
      : request.delivery.kind === 'last-channel'
        ? resolveLastUsedDeliverableChannelId()
        : null;

  if (request.delivery.kind === 'last-channel' && !resolvedDeliveryChannelId) {
    logger.warn(
      {
        jobId: request.jobId,
        taskId: request.taskId,
        source: request.source,
        actionKind: request.actionKind,
        delivery: request.delivery.kind,
      },
      'Scheduled task skipped: no delivery channel available',
    );
    throw new Error(
      'No delivery channel available: no recently used channel supports proactive delivery.',
    );
  }

  // A web task from a side chat replies in its agent's main chat. It then runs
  // apart like `--reply-only`, so the side chat's history is not mixed into the
  // main chat and the run's turn does not land in the side chat. An admin job
  // has no chat of its own, so its web output always goes to the main chat.
  const mainChat =
    request.routine || resolvedDeliveryChannelId !== 'web'
      ? null
      : request.source === 'scheduler-job'
        ? agentMainChatForWebTarget(request.agentId || resolveDefaultAgentId())
        : mainChatForWebTask(request.sessionId, request.taskOwner?.userId);
  const deliverySessionId = mainChat?.id ?? request.sessionId;

  if (request.actionKind === 'system_event') {
    if (request.delivery.kind === 'webhook') {
      await deliverWebhookMessage(
        request.delivery.webhookUrl,
        request.prompt,
        `${sourceLabel}:system`,
      );
      return;
    }
    if (!resolvedDeliveryChannelId) {
      throw new Error(
        'No delivery channel available for scheduled system event delivery.',
      );
    }
    const outcome =
      resolvedDeliveryChannelId === 'web'
        ? deliverWebScheduledMessage(
            deliverySessionId,
            request.prompt,
            `${sourceLabel}:system`,
          )
        : await deliverProactiveMessage(
            resolvedDeliveryChannelId,
            request.prompt,
            `${sourceLabel}:system`,
          );
    if (outcome.status === 'failed') {
      throw new Error(
        `Delivery to ${resolvedDeliveryChannelId} failed: ${outcome.reason || 'unknown error'}`,
      );
    }
    return;
  }

  const runChannelId =
    request.channelId || resolvedDeliveryChannelId || 'scheduler';
  const taskId = request.taskId ?? -1;
  const runKey =
    request.source === 'scheduler-job'
      ? request.sessionId
      : request.taskId != null
        ? `cron:${request.taskId}`
        : undefined;

  let runError: unknown = null;
  const managed = request.routine;
  const ensureCurrentRoutine = () => {
    if (!managed) return;
    const current = getJob(request.taskId!, { kind: 'scheduled_task' });
    if (
      !current?.enabled ||
      current.managed_key !== managed.key ||
      current.managed_scope !== managed.scope
    )
      throw new Error('The routine was stopped before delivery.');
  };
  ensureCurrentRoutine();
  const edition = readRoutineEdition(request.taskRunId);
  if (edition.kind === 'settled') return;
  if (request.routine && edition.kind === 'unmanaged')
    throw new Error('Managed routine edition is missing; execution refused.');
  const saved = edition.kind === 'delivery_pending' ? edition.result : null;
  const lifecycle = new ScheduledDeliveryLifecycle(saved);
  const deliver = async (candidate: ProactiveMessagePayload) => {
    ensureCurrentRoutine();
    if (!saved) lifecycle.prepare(saveEdition(request.taskRunId, candidate));
    const result = lifecycle.beginDelivery();
    requireGatewayWrites();
    if (request.delivery.kind === 'webhook') {
      await deliverWebhookMessage(
        request.delivery.webhookUrl,
        result.text,
        sourceLabel,
        result.artifacts,
      );
      logger.info(
        {
          jobId: request.jobId,
          taskId: request.taskId,
          source: request.source,
          delivery: 'webhook',
          result: result.text,
          artifactCount: result.artifacts?.length || 0,
        },
        'Scheduled task completed',
      );
      lifecycle.settle('delivered');
      return;
    }

    if (!resolvedDeliveryChannelId) {
      throw new Error('No delivery channel available for scheduled delivery.');
    }
    if (
      resolvedDeliveryChannelId === 'tui' &&
      (result.artifacts?.length || 0) === 0 &&
      isSchedulerNoopTuiResult(result.text)
    ) {
      logger.info(
        {
          jobId: request.jobId,
          taskId: request.taskId,
          source: request.source,
          channelId: resolvedDeliveryChannelId,
          result: result.text,
        },
        'Scheduled task completed without TUI delivery',
      );
      lifecycle.settle('suppressed');
      return;
    }
    const outcome =
      resolvedDeliveryChannelId === 'web'
        ? deliverWebScheduledMessage(
            deliverySessionId,
            result.text,
            sourceLabel,
            result.artifacts,
            result.storedMessage,
            result.workId,
          )
        : await deliverProactiveMessage(
            resolvedDeliveryChannelId,
            result.text,
            sourceLabel,
            result.artifacts,
          );
    if (outcome.status === 'failed') {
      throw new Error(
        `Delivery to ${resolvedDeliveryChannelId} failed: ${outcome.reason || 'unknown error'}`,
      );
    }
    if (resolvedDeliveryChannelId === 'web' && outcome.status === 'suppressed')
      noteTaskRun(request.taskRunId, { skipped: true });
    lifecycle.settle(outcome.status);
    logger.info(
      { jobId: request.jobId, taskId: request.taskId, ...lifecycle.finish() },
      'Scheduled task completed',
    );
  };
  if (saved) {
    await deliver(saved);
    return;
  }
  await runGatewayScheduledTask(
    request.sessionId,
    runChannelId,
    request.prompt,
    taskId,
    deliver,
    (error) => {
      runError = error ?? new Error('Scheduled task failed.');
      logger.error(
        {
          jobId: request.jobId,
          taskId: request.taskId,
          source: request.source,
          delivery: request.delivery.kind,
          error,
        },
        'Scheduled task failed',
      );
    },
    runKey,
    request.agentId,
    request.replyOnly || mainChat !== null,
    request.taskOwner,
    request.taskRunId,
  );
  if (runError !== null) {
    const error =
      runError instanceof Error ? runError : new Error(String(runError));
    // A failed delivery already reached the target, or the target is down.
    if (lifecycle.failureStage === 'execution' && !isGatewayReadOnly()) {
      await notifyRunFailure(error, {
        request,
        channelId: resolvedDeliveryChannelId,
        sessionId: deliverySessionId,
        source: `${sourceLabel}:failure`,
        deliverProactiveMessage,
        deliverWebhookMessage,
      });
    }
    throw error;
  }
  logger.info(
    { jobId: request.jobId, taskId: request.taskId, ...lifecycle.finish() },
    'Scheduled run settled',
  );
}

/**
 * Run history announces stored task failures. Other jobs notify their delivery
 * target directly. A run refused for lack of credit says so once per
 * target instead (`out-of-credit.ts`). Best effort: the run's error is what
 * propagates.
 */
async function notifyRunFailure(
  error: Error,
  target: {
    request: SchedulerDispatchRequest;
    channelId: string | null;
    sessionId: string;
    source: string;
  } & Pick<
    ScheduledDeliveryDependencies,
    'deliverProactiveMessage' | 'deliverWebhookMessage'
  >,
): Promise<void> {
  const { request, channelId, sessionId, source } = target;
  const credit = outOfCredit(error);
  // Stored tasks report the failure from run history, including any auto-pause.
  if (!credit && request.source === 'scheduled-task' && request.taskRunId)
    return;
  const text = credit
    ? outOfCreditNotice(
        request.delivery.kind === 'webhook'
          ? request.delivery.webhookUrl
          : channelId === 'web'
            ? `web:${sessionId}`
            : String(channelId),
        credit,
        request.taskId
          ? getJob(request.taskId, { kind: 'scheduled_task' })?.tz
          : null,
      )
    : `Your scheduled run couldn’t finish${routineFailureReason(error)}.`;
  if (!text) return;
  try {
    if (request.delivery.kind === 'webhook') {
      await target.deliverWebhookMessage(
        request.delivery.webhookUrl,
        text,
        source,
      );
    } else if (channelId === 'web') {
      deliverWebScheduledMessage(
        sessionId,
        credit ? text : { text, errorDetails: error.message },
        source,
      );
    } else if (channelId) {
      await target.deliverProactiveMessage(channelId, text, source);
    }
  } catch (notifyError) {
    logger.warn(
      { jobId: request.jobId, taskId: request.taskId, error: notifyError },
      'Scheduled task failure notice not delivered',
    );
  }
}

function isSchedulerNoopTuiResult(text: string): boolean {
  if (isHeartbeatOkText(text)) return true;

  const normalized = text.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalized) return true;

  const reportsNoWork =
    normalized.startsWith('nothing to report') ||
    normalized.startsWith('no work to report') ||
    normalized.startsWith('no pending work');
  if (!reportsNoWork) return false;

  return (
    normalized.includes('no pending') ||
    normalized.includes('no queued') ||
    normalized.includes('no changes') ||
    normalized.includes('idle')
  );
}
