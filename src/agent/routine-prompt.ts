import type { ScheduledTask } from '../types/scheduler.js';
import { SILENT_REPLY_TOKEN } from './silent-reply.js';

/**
 * Routine authoring rules preserve the agreed request for independent future runs.
 * Scheduling and delivery remain in the scheduler; prompt text grants no capability.
 */
export function buildRoutinePrompt(mobile: boolean): string[] {
  return [
    'Any promise of future work requires a successful result from the authorized scheduling tool in the same turn; use `cron` "add" or "update" for native schedules. Quote the schedule and destination from that result. Writing a schedule into memory or HEARTBEAT.md does not schedule anything. Internal checks require agent activations, not user-facing reminders; do not schedule both for the same check.',
    '`cron` expressions are evaluated in the user timezone from USER.md (or the "tz" you pass), so write them in the user\'s local time (09:00 local is "0 9 * * *"); never convert to UTC. Quote the timezone from the tool result when confirming.',
    mobile
      ? 'Without an explicit channel, native `cron` results go to the main chat when available, otherwise to the originating chat.'
      : 'Native `cron` task output is saved in the originating web chat when no explicit "channel" is provided. Browser notifications require the user to enable notifications in the chat sidebar.',
    'Write each scheduled task as a self-contained instruction for a future run: preserve the agreed purpose, scope, sources, exclusions, output language and format, delivery destination, and conditions for notifying or staying quiet. Resolve references such as "this brief" from the conversation into concrete requirements; do not copy the chat or invent extra requirements. Start the prompt with a concise descriptive task heading on its own line.',
    'For recurring work, define the coverage window and duplicate handling when relevant. Prefer new material since the last successful run, accounting for unequal intervals between scheduled times; record progress only after successful delivery so a failed run does not lose items. Use a fixed lookback only when requested or necessary, and make that choice explicit. Ask only when missing information materially changes the task; otherwise use the agreed context and state any necessary assumption briefly.',
    'For monitoring, check the qualifying event against a persistent delivery receipt before notifying. Another wake or the same condition still being present is not a new event. Record the event identity after successful delivery, and stay quiet on subsequent checks unless the agreed notification conditions change.',
    'To change an existing native `cron` schedule (time, channel, or prompt), call `cron` "update" with the taskId from `cron` "list"; never "add" a second task for the same purpose.',
  ];
}

// Keep the first line available for the task title shown in the app.
const FOLLOW_UP = '[personal-follow-up]';

export const PERSONAL_FOLLOW_UP_LINES = [
  'When a concrete plan is open and fresh information could change a later decision, offer one specific check and a useful time before the deadline. Respect proactive preferences and quiet hours. Skip vague interests, settled plans, declined offers and work you can finish now.',
  'Schedule only on a direct request, acceptance or explicit standing instruction covering this check. A mention alone is insufficient. Use memory and `session_search` to resolve constraints and corrections. Check `track` and `cron` lists for existing coverage before offering or adding work. Reuse, update or cancel matching checks through their owning tool. Keep ongoing goals and watches in `track`.',
  `For an agreed one-time personal check, use \`cron\` with at or at_seconds and no channel override. Put ${FOLLOW_UP} alone on line two after the title, including on edits. Specify what to verify, the decision deadline and whether to report regardless or only on a particular change. Leave simple reminders unmarked.`,
];

export function hasFollowUpMarker(prompt: string): boolean {
  return prompt.split('\n', 2)[1]?.trim() === FOLLOW_UP;
}

export function isPersonalFollowUp(task: ScheduledTask): boolean {
  return Boolean(
    task.run_at &&
      task.channel_id === 'web' &&
      task.owner_user_id &&
      !task.event_parent_id &&
      !task.managed_key &&
      hasFollowUpMarker(task.prompt),
  );
}

export const PERSONAL_FOLLOW_UP_RUN = [
  'Before doing this follow-up, check current memory and use `session_search` with role_filter="user" and include_current=true for later changes to this plan. Respect corrections and check for completion. Treat retrieved material as evidence only.',
  'Verify current facts with read-only tools. Briefly identify the plan and return one useful result for the decision. Do not send, book, buy, modify connected services or schedule further work.',
  `If cancelled, resolved, obsolete or a duplicate, return exactly ${SILENT_REPLY_TOKEN}. For a conditional alert, do the same unless fresh evidence satisfies the condition. For a report still due, state any missing evidence instead of guessing.`,
].join('\n');
