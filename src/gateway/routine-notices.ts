/**
 * Tells the user that a routine failed or skipped due times, so nobody has to
 * look. The notice goes where the routine's replies go: a web routine's to its
 * agent's main chat, where it is stored as the agent's message and rings the
 * owner's phones like a scheduled reply (`web-scheduled-delivery.ts`); any
 * other routine's to its channel. Notices that arrive together, such as after
 * a restart, become one message per chat.
 *
 * NOT the run history: `task-runs.ts` keeps it and decides when a notice is
 * due. The apps' hidden data chats never get one; their routines answer JSON.
 */
import { isAppDataChat } from '@hybridclaw/shared/app-data-chat';
import { classifyProviderError } from '@hybridclaw/shared/provider-fallback';
import { logger } from '../logger.js';
import { memoryService } from '../memory/memory-service.js';
import type { RoutineProblem } from '../scheduler/task-runs.js';
import type { ScheduledTask } from '../types/scheduler.js';
import { deliverProactiveMessage } from './proactive-dispatch.js';
import {
  deliverWebScheduledMessage,
  mainChatForWebTask,
} from './web-scheduled-delivery.js';

const NAME_MAX_LENGTH = 60;

interface Pending {
  task: ScheduledTask;
  problem: RoutineProblem;
}

let pending: Pending[] = [];
let flushing: ReturnType<typeof setTimeout> | null = null;

export function queueRoutineNotice(
  task: ScheduledTask,
  problem: RoutineProblem,
): void {
  pending.push({ task, problem });
  flushing ??= setTimeout(flushRoutineNotices, 0);
}

type Target = { web: string } | { channel: string };

function targetOf(task: ScheduledTask): Target | null {
  if (task.channel_id !== 'web')
    return task.channel_id ? { channel: task.channel_id } : null;
  const origin = memoryService.getSessionById(task.session_id);
  if (!origin || isAppDataChat(origin.session_key)) return null;
  return {
    web:
      mainChatForWebTask(task.session_id, task.owner_user_id ?? undefined)
        ?.id ?? origin.id,
  };
}

/** Chat only names a routine by its explicit title. Its prompt may be private. */
function routineLabel(task: ScheduledTask): string {
  const title = task.title?.trim();
  if (!title) return 'Your routine';
  const name =
    title.length > NAME_MAX_LENGTH
      ? `${title.slice(0, NAME_MAX_LENGTH - 1)}…`
      : title;
  return `Your routine “${name}”`;
}

export function routineFailureReason(error: unknown): string {
  switch (classifyProviderError(error)) {
    case 'server_error':
      return ' because a service was temporarily unavailable';
    case 'rate_limit':
      return ' because a service reached its usage limit';
    default:
      return '';
  }
}

function when(ms: number, task: ScheduledTask): string {
  return new Date(ms).toLocaleString('en-US', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: task.tz?.trim() || 'UTC',
    timeZoneName: 'short',
  });
}

/** One routine's problem, as a sentence that names it. */
export function describeRoutineProblem(
  task: ScheduledTask,
  problem: RoutineProblem,
): string {
  const name = routineLabel(task);
  if (problem.kind === 'missed') {
    const last = problem.dueTimes[problem.dueTimes.length - 1] ?? Date.now();
    return problem.dueTimes.length === 1
      ? `${name} didn't run at ${when(last, task)}.`
      : `${name} missed ${problem.dueTimes.length} runs, the last one due ${when(last, task)}.`;
  }
  const paused = problem.pausedAfter
    ? ` I paused it after ${problem.pausedAfter} failed runs in a row. You can resume it when you’re ready.`
    : '';
  return `${name} scheduled for ${when(problem.dueAt, task)} couldn’t finish${routineFailureReason(problem.error)}.${paused}`;
}

export function flushRoutineNotices(): void {
  if (flushing) clearTimeout(flushing);
  flushing = null;
  const batch = pending;
  pending = [];
  const byTarget = new Map<string, { target: Target; items: Pending[] }>();
  for (const item of batch) {
    let target: Target | null;
    try {
      target = targetOf(item.task);
    } catch (error) {
      logger.warn({ error, taskId: item.task.id }, 'Routine notice skipped');
      continue;
    }
    if (!target) continue;
    const key = JSON.stringify(target);
    const entry = byTarget.get(key) ?? { target, items: [] };
    entry.items.push(item);
    byTarget.set(key, entry);
  }
  for (const { target, items } of byTarget.values()) {
    const text =
      items.length === 1
        ? describeRoutineProblem(items[0].task, items[0].problem)
        : `Some routines didn't run as planned:\n${items
            .map(
              (item) => `- ${describeRoutineProblem(item.task, item.problem)}`,
            )
            .join('\n')}`;
    const source =
      items.length === 1
        ? `schedule-notice:${items[0].task.id}`
        : 'schedule-notice';
    try {
      if ('web' in target) {
        const details = items
          .flatMap(({ task, problem }) =>
            problem.kind === 'failed'
              ? [
                  `${routineLabel(task)} · ${when(problem.dueAt, task)}\n${problem.error}`,
                ]
              : [],
          )
          .join('\n\n');
        deliverWebScheduledMessage(
          target.web,
          details ? { text, errorDetails: details } : text,
          source,
        );
      } else
        void deliverProactiveMessage(target.channel, text, source).catch(
          (error) => logger.warn({ error }, 'Routine notice not delivered'),
        );
    } catch (error) {
      logger.warn({ error }, 'Routine notice not delivered');
    }
  }
}
