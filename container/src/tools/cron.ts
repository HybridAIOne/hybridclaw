/**
 * The cron tool describes the user's intent for a future run.
 * The gateway owns persistence, authorization and delivery.
 */
import type { ToolDefinition } from '../types.js';

const checkKinds = [
  'offer',
  'accepted',
  'requested_later',
  'standing',
  'other',
];
const checkHelp =
  'For a mobile one-shot, set personal_check to "offer" if the user only asked about current facts or gave a deadline (ask and wait, no job), "accepted" after a yes to an earlier offer, "requested_later" for an explicit request to check later, "standing" for an existing instruction covering this check, or "other" for reminders and non-check tasks.';

export function classifyPersonalCheck(value: unknown): boolean | string {
  if (typeof value !== 'string' || !checkKinds.includes(value))
    return 'Error: ' + checkHelp;
  if (value === 'offer')
    return 'Error: nothing scheduled. Offer the user a specific check and wait for acceptance.';
  return value !== 'other';
}

export const CRON_TOOL_DEFINITION: ToolDefinition = {
  type: 'function',
  function: {
    name: 'cron',
    description:
      'Manage scheduled tasks and reminders. A deadline or question about current facts does not authorize scheduling. Before adding a task require an explicit request for future work, acceptance of an offer or a covering standing instruction. Otherwise ask and wait. Actions:\n' +
      '- "list": show all scheduled tasks\n' +
      '- "add": create a task. Provide execution instruction in "prompt" (or aliases "message"/"text"), plus one schedule field: "at" (ISO-8601 one-shot), "at_seconds" (one-shot seconds from now), "cron" (recurring 5-field cron expression, evaluated in the user timezone from USER.md, or in "tz" when given), or "every" (recurring interval seconds). Optional "channel" overrides where the generated result is delivered. In heartbeat sessions "channel" is required. Web chat output is saved in the originating conversation.\n' +
      '- "update": change an existing task by taskId (get it from "list"). Provide any of "prompt", "channel", and at most one schedule field ("at"/"at_seconds", "cron"[+"tz"], or "every") to change; omitted fields keep their current value. Use this instead of "remove" + "add" when changing the time, channel, or prompt of a schedule the user already has, so the task keeps its id and does not duplicate.\n' +
      '- "remove": delete a task by taskId\n' +
      'A goal’s check-in and a todo’s reminder belong to the `track` and `todo` tools ("every"/"at", "remind"); never add a cron task for the same thing.\n' +
      'The "prompt" is what the model will receive when the task fires. Use an explicit instruction (not the original user sentence). If you set "channel", describe the content to generate for that destination instead of telling the model to send it itself. A success result means the task is saved and returns its id; an Error result means nothing was scheduled. Quote the id and schedule from the result when confirming to the user.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description:
            'Action to perform: "list", "add", "update", or "remove"',
        },
        prompt: {
          type: 'string',
          description:
            'Execution instructions (required for "add", optional for "update"). Start with a short title on its own line.',
        },
        personal_check: {
          type: 'string',
          enum: checkKinds,
          description: checkHelp,
        },
        at: {
          type: 'string',
          description:
            'ISO-8601 timestamp for one-shot schedule (e.g. "2025-01-15T14:30:00Z")',
        },
        at_seconds: {
          type: 'number',
          description:
            'One-shot schedule as seconds from now (e.g. 600 for 10 minutes from now)',
        },
        cron: {
          type: 'string',
          description:
            'Standard 5-field cron expression for recurring schedule, written in local time of the user timezone (e.g. "0 9 * * *" for 09:00). Do not convert to UTC.',
        },
        tz: {
          type: 'string',
          description:
            'Optional IANA timezone for "cron" (e.g. "Europe/Berlin"). Defaults to the user timezone from USER.md, then UTC.',
        },
        every: {
          type: 'number',
          description:
            'Interval in seconds for simple recurring schedule (minimum 10)',
        },
        channel: {
          type: 'string',
          description:
            'Optional delivery channel override for "add" or "update" (for example an email address, Discord channel id, Telegram target, iMessage handle, or "tui")',
        },
        taskId: {
          type: 'number',
          description:
            'Task ID to change (required for "update") or delete (required for "remove")',
        },
      },
      required: ['action'],
    },
  },
};
