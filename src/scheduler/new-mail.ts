/**
 * Decides whether a scheduled look at the user's mail can be skipped because
 * nothing arrived since the last one. Only a plain "no new mail" from the
 * platform skips a look: any doubt runs it, and so does the first look of each
 * day, since a look can also report what earlier mail announced for today.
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
import { listTaskRuns } from './task-runs.js';

// The app's mail watches and the folder each reads. Its deadline watch is
// absent: it looks once a day, at dates from mail it already read.
const WATCHED_FOLDERS = {
  '[Hy app: Packages]': 'inbox',
  '[Hy app: Sent mail]': 'sent',
} as const;
// Engineering choices (2026-12-28): looks overlap by 10 minutes for mail the
// provider lists late, and an answer slower than 30 s counts as no answer.
const OVERLAP_MS = 600_000;
const TIMEOUT_MS = 30_000;

type WatchedFolder = (typeof WATCHED_FOLDERS)[keyof typeof WATCHED_FOLDERS];

/** The folder a mail watch reads; undefined for every other task. */
export function watchedMailFolder(
  task: ScheduledTask,
): WatchedFolder | undefined {
  if (!task.cron_expr) return undefined;
  return Object.entries(WATCHED_FOLDERS).find(([marker]) =>
    task.prompt.startsWith(marker),
  )?.[1];
}

/** For a run already in the task's history: the one before it is the last look. */
export async function hasNoNewMail(
  task: ScheduledTask,
  folder: WatchedFolder,
  now = Date.now(),
): Promise<boolean> {
  const apiKey = readHybridAIApiKey();
  if (!apiKey) return false;
  // Not the task's `last_status`: it stays `success` when a run is interrupted.
  const last = listTaskRuns(task.id, 2)[1];
  const lookedAt = parseSchedulerTimestampMs(last?.started_at);
  if (
    lookedAt === null ||
    (last?.outcome !== 'done' && last?.outcome !== 'skipped')
  )
    return false;
  const day = (ms: number) =>
    currentDateStampInTimezone(resolveSchedulerTimeZone(task.tz), new Date(ms));
  if (day(lookedAt) !== day(now)) return false;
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
    return answer?.new_mail === false;
  } catch (err) {
    logger.warn({ taskId: task.id, err }, 'New mail check failed; looking');
    return false;
  }
}
