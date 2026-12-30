/**
 * Decides whether a scheduled look at the user's mail can be skipped because
 * nothing arrived since the last one. Only a plain "no new mail" from the
 * platform skips a look: any doubt runs it, and so does the first look of each
 * day, since a look can also report what earlier mail announced for today.
 * The app's general check also reads calendars and other services, so its first
 * look of every three hours runs; between those, only new mail starts one.
 *
 * NOT an event trigger (`event-triggers.ts`), which starts a run because mail
 * arrived; this only holds back a run that is due anyway.
 */
import { normalizeBaseUrl } from '@hybridclaw/shared/base-url';
import { currentDateStampInTimezone } from '@hybridclaw/shared/workspace-time';
import { readHybridAIApiKey } from '../auth/hybridai-auth.js';
import { HYBRIDAI_BASE_URL } from '../config/config.js';
import { logger } from '../logger.js';
import type { ScheduledTask } from '../types/scheduler.js';
import {
  parseSchedulerTimestampMs,
  resolveSchedulerTimeZone,
} from './schedule-time.js';
import { listTaskRuns, MAX_TASK_RUNS } from './task-runs.js';

// The app's mail watches and the folder each reads. Its deadline watch is
// absent: it looks once a day, at dates from mail it already read.
const WATCHES: Record<string, MailWatch> = {
  '[Hy app: Packages]': { folder: 'inbox' },
  '[Hy app: Sent mail]': { folder: 'sent' },
  '[HybridClaw app: For your attention]': { folder: 'inbox', everyHours: 3 },
};
// Engineering choices (2026-12-28): looks overlap by 10 minutes for mail the
// provider lists late, and an answer slower than 30 s counts as no answer.
const OVERLAP_MS = 600_000;
const TIMEOUT_MS = 30_000;

interface MailWatch {
  folder: 'inbox' | 'sent';
  /** Reads more than mail: looks this often even when no mail is known of. */
  everyHours?: number;
}

/** What a mail watch reads; undefined for every other task. */
export function mailWatch(task: ScheduledTask): MailWatch | undefined {
  if (!task.cron_expr) return undefined;
  return Object.entries(WATCHES).find(([marker]) =>
    task.prompt.startsWith(marker),
  )?.[1];
}

/** For a run already in the task's history. */
export async function hasNoNewMail(
  task: ScheduledTask,
  { folder, everyHours = 24 }: MailWatch,
  now = Date.now(),
): Promise<boolean> {
  const apiKey = readHybridAIApiKey();
  if (!apiKey) return false;
  // Not the task's `last_status`: it stays `success` when a run is interrupted.
  const [, ...earlier] = listTaskRuns(task.id, MAX_TASK_RUNS);
  const last = earlier[0]?.outcome;
  if (last !== 'done' && last !== 'skipped') return false;
  // Since the last real look, not a held-back run: a mailbox that could not be
  // asked then may have had mail. Only a look that reached the agent has a cost.
  const lookedAt = parseSchedulerTimestampMs(
    earlier.find(
      (run) =>
        run.outcome === 'done' || (run.outcome === 'skipped' && run.cost),
    )?.started_at,
  );
  if (lookedAt === null) return false;
  const timeZone = resolveSchedulerTimeZone(task.tz);
  const period = (ms: number) => {
    const date = new Date(ms);
    const hour = Number(
      date.toLocaleString('en-US', {
        hour: 'numeric',
        hourCycle: 'h23',
        timeZone,
      }),
    );
    return `${currentDateStampInTimezone(timeZone, date)} ${Math.floor(hour / everyHours)}`;
  };
  if (period(lookedAt) !== period(now)) return false;
  try {
    const query = new URLSearchParams({
      folder,
      since: new Date(lookedAt - OVERLAP_MS).toISOString(),
    });
    const response = await fetch(
      `${normalizeBaseUrl(HYBRIDAI_BASE_URL)}/api/v1/connectors/mail/new?${query}`,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!response.ok) return false;
    const answer = (await response.json()) as { new_mail?: unknown } | null;
    // Null: no mailbox is connected or one could not be asked. A mail watch
    // looks then; the general check waits for its next three hours.
    return (
      answer?.new_mail === false ||
      (everyHours < 24 && answer?.new_mail === null)
    );
  } catch (err) {
    logger.warn({ taskId: task.id, err }, 'New mail check failed; looking');
    return false;
  }
}
