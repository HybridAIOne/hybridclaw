/**
 * Executes one stored task at a time, retaining the scheduler's run history.
 * Managed editions are claimed durably; a retry delivers saved output only.
 * Interrupted one-shots are paused for review rather than replayed blindly.
 * A task in an app's data chat skips its runs while nobody reads them, and an
 * app's mail watch skips a look when no mail arrived.
 * This module never chooses a routine's schedule or policy.
 */
import { isAppDataChat } from '@hybridclaw/shared/app-data-chat';
import { isPersonalFollowUp } from '../agent/routine-prompt.js';
import { logger } from '../logger.js';
import {
  deleteJob,
  disableJobWithError,
  getAllJobs,
  getJob,
  markJobFailure,
  markJobRunStarted,
  markJobSuccess,
} from '../memory/jobs.js';
import { getSessionById } from '../memory/sessions.js';
import { isTodoReminderSettled } from '../todos/todo-store.js';
import type { ScheduledTask } from '../types/scheduler.js';
import { isConnectorEventCurrent } from './connector-events.js';
import { isTriggerRunCurrent, triggerRunPrompt } from './event-triggers.js';
import { hasNoNewMail, watchedMailFolder } from './new-mail.js';
import { outOfCredit } from './out-of-credit.js';
import {
  claimRoutineEdition,
  deliveredEdition,
  pendingEdition,
  resumeEdition,
} from './routine-editions.js';
import { parseSchedulerTimestampMs } from './schedule-time.js';
import {
  dbTaskLabel,
  type SchedulerDispatchRequest,
  wrapCronPrompt,
} from './scheduler.js';
import { finishTaskRun, noteTaskRun, startTaskRun } from './task-runs.js';

const MAX_CONSECUTIVE_FAILURES = 5;
const UNREAD_FOR_MS = 7 * 86_400_000;
const active = new Set<number>();

// Only the app reads a data chat, with `/schedule results` when it opens: a run
// nobody read for a week is spent on an app nobody uses. An alert rings the phone,
// so it runs regardless.
function nobodyReads(task: ScheduledTask): boolean {
  const chat = getSessionById(task.session_id);
  if (task.alert || !chat || !isAppDataChat(chat.session_key)) return false;
  const read = parseSchedulerTimestampMs(
    task.results_read_at ?? task.created_at,
  );
  return read !== null && Date.now() - read > UNREAD_FOR_MS;
}
async function dispatchDbTask(
  task: ScheduledTask,
  runner: (request: SchedulerDispatchRequest) => Promise<void>,
  taskRunId?: number,
): Promise<void> {
  // Only a mail watch waits for an answer; any other task starts right away.
  const mailFolder = watchedMailFolder(task);
  // A reminder of a todo that is already done has nothing to say.
  if (
    isTodoReminderSettled(task.id) ||
    nobodyReads(task) ||
    !isConnectorEventCurrent(task) ||
    !isTriggerRunCurrent(task) ||
    (mailFolder && (await hasNoNewMail(task, mailFolder)))
  ) {
    noteTaskRun(taskRunId, { skipped: true });
    return;
  }
  // A trigger shows when it last ran, whichever event ran it.
  if (task.trigger_event && task.event_parent_id)
    markJobRunStarted(task.event_parent_id);
  const prompt = wrapCronPrompt(
    dbTaskLabel(task.id),
    task.trigger || task.trigger_event ? triggerRunPrompt(task) : task.prompt,
    task.tz || undefined,
    task.channel_id,
  );
  await runner({
    source: 'scheduled-task',
    ...(task.managed_key && task.managed_scope
      ? { routine: { key: task.managed_key, scope: task.managed_scope } }
      : {}),
    taskId: task.id,
    ...(task.event_parent_id
      ? { resultSourceTaskId: task.event_parent_id }
      : {}),
    ...(task.owner_user_id
      ? {
          taskOwner: { userId: task.owner_user_id, sessionId: task.session_id },
        }
      : {}),
    sessionId: task.session_id,
    channelId: task.channel_id,
    prompt,
    actionKind: 'agent_turn',
    delivery: {
      kind: 'channel',
      channelId: task.channel_id,
    },
    ...(task.reply_only || isPersonalFollowUp(task) ? { replyOnly: true } : {}),
    ...(taskRunId ? { taskRunId } : {}),
  });
}

const DB_TASK_FAILED = {
  'One-shot': 'One-shot task failed (task preserved)',
  Interval: 'Interval task failed',
  Cron: 'Cron task failed',
} as const;

/** Run history must never stop or fail a run. */
function recordRun<T>(task: ScheduledTask, write: () => T): T | undefined {
  try {
    return write();
  } catch (err) {
    logger.warn({ taskId: task.id, err }, 'Task run history not recorded');
    return undefined;
  }
}

/** Fires a stored task for the time it was due; a one-shot goes once it ran. */
export function fireDbTask(
  task: ScheduledTask,
  dueMs: number,
  kind: keyof typeof DB_TASK_FAILED,
  details: Record<string, unknown>,
  runner: (request: SchedulerDispatchRequest) => Promise<void>,
): void {
  if (active.has(task.id)) return;
  logger.info(
    { taskId: task.id, ...details, prompt: task.prompt },
    `${kind} task firing`,
  );
  markJobRunStarted(task.id);
  const run = task.managed_key
    ? (pendingEdition(task) ?? claimRoutineEdition(task, dueMs))
    : recordRun(task, () => startTaskRun(task, dueMs));
  if (run === null) return;
  if (run && task.managed_key) resumeEdition(run);
  active.add(task.id);
  // A reschedule resets last_run. Never let the old run consume the new slot
  // or report a failure for a check the user has cancelled.
  const superseded = () => {
    if (!isPersonalFollowUp(task)) return false;
    const current = getJob(task.id, { kind: 'scheduled_task' });
    if (current?.enabled && current.run_at === task.run_at) return false;
    if (run)
      recordRun(task, () => {
        noteTaskRun(run, { skipped: true });
        finishTaskRun(task, run);
      });
    return true;
  };
  // Success and failure are separate branches: an error while recording a
  // run that succeeded must not mark it failed after it was marked done.
  dispatchDbTask(task, runner, run)
    .then(
      () => {
        if (superseded()) return;
        deliveredEdition(run);
        markJobSuccess(task.id);
        if (run) recordRun(task, () => finishTaskRun(task, run));
        if (task.run_at) deleteJob(task.id);
      },
      (err) => {
        if (superseded()) return;
        const current = task.managed_key
          ? getJob(task.id, { kind: 'scheduled_task' })
          : null;
        const stopped =
          task.managed_key &&
          (!current?.enabled ||
            current.managed_scope !== task.managed_scope ||
            current.managed_key !== task.managed_key);
        // A run refused for lack of credit runs again once there is credit.
        const failure = stopped
          ? { disabled: false, consecutiveErrors: 0 }
          : markJobFailure(task.id, MAX_CONSECUTIVE_FAILURES, err, {
              counts: !outOfCredit(err),
            });
        if (run)
          recordRun(task, () =>
            finishTaskRun(task, run, {
              error: err,
              ...(failure.disabled
                ? { pausedAfter: failure.consecutiveErrors }
                : {}),
            }),
          );
        logger.error({ taskId: task.id, err }, DB_TASK_FAILED[kind]);
        if (failure.disabled) {
          logger.warn(
            { taskId: task.id, consecutiveErrors: failure.consecutiveErrors },
            'Scheduled task auto-disabled after repeated failures',
          );
        }
      },
    )
    .catch((err) =>
      logger.error({ taskId: task.id, err }, 'Recording a task run failed'),
    )
    .finally(() => active.delete(task.id));
}

/** An interrupted one-shot may already have produced side effects. */
export function recoverInterruptedOneShotTasks(): void {
  for (const task of getAllJobs({
    kind: 'scheduled_task',
    enabledOnly: true,
  })) {
    if (
      task.run_at &&
      task.last_run &&
      task.last_status === null &&
      !active.has(task.id)
    ) {
      disableJobWithError(
        task.id,
        'One-shot task interrupted by runtime shutdown; review its effects and reschedule it before retrying.',
      );
    }
  }
}
