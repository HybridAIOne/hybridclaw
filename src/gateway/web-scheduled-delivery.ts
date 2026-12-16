/**
 * Scheduled web output is delivered at run time to its agent's main chat, or
 * to the conversation that created the task when that agent has none. Unlike
 * transport queues, durable history is the delivery target; push is only a
 * best-effort alert and cannot turn a stored reminder into a failed job.
 */

import { createHash } from 'node:crypto';
import { isAppDataChat } from '@hybridclaw/shared/app-data-chat';
import { logger } from '../logger.js';
import { getAgentMainSession } from '../memory/agent-main-session.js';
import { withMemoryDatabase } from '../memory/database.js';
import { setMessageEmailDraft } from '../memory/db.js';
import { claimMemoryValue } from '../memory/kv.js';
import { memoryService } from '../memory/memory-service.js';
import { setMessageApproval } from '../memory/message-approval.js';
import { isGatewayReadOnly } from '../security/dispatch-mode.js';
import { recordTrackedDraft } from '../tracking/follow-through.js';
import type { ArtifactMetadata } from '../types/execution.js';
import type { Session } from '../types/session.js';
import { MAIL_REFERENCE } from '../work/notice-mail.js';
import { skipWorkNotification } from '../work/work-delivery.js';
import { readWork, updateWork, type WorkRecord } from '../work/work-store.js';
import { waitWhileAtComputer } from './computer-presence.js';
import type { StoredProactiveMessage } from './fullauto-runtime.js';
import { webNotificationSessionOperator } from './web-notification-store.js';
import {
  notifyWebSession,
  type WebNotificationDelivery,
} from './web-notifications.js';

/**
 * Rings the chat owner's phones after the reply is stored. A reminder shows
 * the assistant's name and the reminder itself. A task added with `--alert`
 * rings with the first item its reply lists instead, and not at all when it
 * lists none, so a phone never shows such a reply's raw list. With
 * `--reply-only` as well, the reply is a message written for the chat, so it
 * rings like a reminder of the alert's kind. Best effort: looked up after the
 * reply is stored, and a failure only loses the alert. It waits while the
 * owner is at a computer (`computer-presence.ts`).
 */
async function alertPhones(
  delivery: WebNotificationDelivery | null,
  source: string,
  sessionId: string,
  agentId: string,
  text: string,
  messageId: number,
  workId?: string,
): Promise<void> {
  const taskId = /^schedule:(\d+)$/.exec(source)?.[1];
  const task = taskId
    ? (await import('../memory/jobs.js')).getJob(Number(taskId), {
        kind: 'scheduled_task',
      })
    : null;
  const alert = task?.alert;
  const reminder =
    !alert && delivery?.devices.length && delivery.state.preferences.reminder;
  if (!alert && !reminder) return;
  const [{ getAgentById }, push] = await Promise.all([
    import('../agents/agent-registry.js'),
    import('./mobile-push.js'),
  ]);
  const agent = getAgentById(agentId);
  const assistant = push.phoneAssistantName(agentId, agent);
  if (alert && task?.reply_only) {
    if (!delivery) return;
    await push.sendMobilePush(delivery.devices, {
      ...push.reminderAlert({
        notification: delivery.notification,
        assistant,
        text,
        unread: unreadReminders(delivery),
        messageId,
        workId,
      }),
      kind: alert,
    });
  } else if (alert) {
    await push.alertListedItems({
      sessionId,
      kind: alert,
      assistant,
      text,
      messageId,
      workId,
    });
  } else if (delivery) {
    await push.sendMobilePush(
      delivery.devices,
      push.reminderAlert({
        notification: delivery.notification,
        assistant,
        text,
        unread: unreadReminders(delivery),
        messageId,
        workId,
      }),
    );
  }
}

function unreadReminders(delivery: WebNotificationDelivery): number {
  return delivery.state.notifications.filter(
    (notice) => notice.kind === 'reminder',
  ).length;
}

/**
 * Where a web task's replies go instead of the chat that created it: its
 * agent's main chat (2026-10-08, product owner: Hy's crons always reach the
 * main chat, never a side chat the user rarely opens). Null when the task's
 * chat is not a web chat, is the main chat itself, is one of the apps' hidden
 * data chats, or its agent has none.
 * Looked up per run, so stored tasks follow a new main chat.
 */
export function mainChatForWebTask(
  taskSessionId: string,
  ownerUserId?: string,
): Session | null {
  const origin = memoryService.getSessionById(taskSessionId);
  if (origin?.channel_id !== 'web' || isAppDataChat(origin.session_key))
    return null;
  // An authenticated main chat is already the owner’s destination. This also
  // keeps one-shot routine tests out of another owner’s newer main chat.
  if (ownerUserId && origin.session_key.startsWith('main-')) return null;
  const main = getAgentMainSession(origin.agent_id);
  return main && main.session_key !== origin.session_key ? main : null;
}

/**
 * Where a bare `web` target goes when the run has no web chat of its own (an
 * admin job, heartbeat, a queued notice): its agent's main chat. Throws rather
 * than guess another web chat, which may belong to a different user or agent.
 */
export function agentMainChatForWebTarget(agentId: string): Session {
  const main = getAgentMainSession(agentId);
  if (!main)
    throw new Error(
      `Agent "${agentId}" has no main web chat to deliver to. Open the agent's chat in the HybridAI app, or schedule from the web chat that should receive the output.`,
    );
  return main;
}

function claimNotice(work: WorkRecord, agentId: string): boolean {
  if (!work.owner || work.agentId !== agentId) return false;
  const reference = work.evidence[0]?.reference.trim() ?? '';
  if (/^event:\S+$/.test(reference)) return true;
  if (!MAIL_REFERENCE.test(reference)) return false;
  // Use the verified owner and agent, independently of the task and chat IDs.
  // Store a digest so this index does not duplicate connector identifiers.
  const key = createHash('sha256')
    .update(JSON.stringify([work.owner, reference]))
    .digest('hex');
  return claimMemoryValue(agentId, `proactive-mail:${key}`, true);
}

export function deliverWebScheduledMessage(
  sessionId: string,
  message: string | { text: string; errorDetails: string },
  source: string,
  artifacts?: ArtifactMetadata[],
  storedMessage?: StoredProactiveMessage,
  workId?: string,
):
  | { status: 'delivered'; messageId: number }
  | { status: 'suppressed'; messageId?: never } {
  if (isGatewayReadOnly()) return { status: 'suppressed' };
  const text = typeof message === 'string' ? message : message.text;
  const session = memoryService.getSessionById(sessionId);
  if (session?.channel_id !== 'web')
    throw new Error('Scheduled web delivery requires an existing web session.');
  const saved = withMemoryDatabase((db) =>
    db.transaction(() => {
      const previous = workId ? readWork(workId) : null;
      const alreadySaved =
        previous?.sessionId === session.id && previous.savedAt
          ? previous.messageId
          : null;
      // Claim the mail and save the visible reply in one transaction. A failed
      // save rolls the claim back. Delivery retries never ring twice.
      if (previous?.noticeEvidence) {
        if (alreadySaved) return { messageId: alreadySaved, replayed: true };
        if (!claimNotice(previous, session.agent_id)) return null;
      }
      const messageId =
        alreadySaved ??
        (storedMessage?.sessionId === session.id
          ? storedMessage.id
          : memoryService.storeMessage({
              sessionId: session.id,
              userId: 'scheduler',
              username: 'Hy',
              role: 'assistant',
              content: text,
              agentId: session.agent_id,
              artifacts,
              source,
            }));
      if (typeof message !== 'string')
        db.prepare('UPDATE messages SET error_details = ? WHERE id = ?').run(
          message.errorDetails,
          messageId,
        );
      // A run kept apart from this chat stored its reply elsewhere; the copy here
      // shows the same email or approval card.
      if (storedMessage && storedMessage.sessionId !== session.id) {
        if (storedMessage.emailDraft)
          setMessageEmailDraft(messageId, storedMessage.emailDraft);
        if (storedMessage.approval)
          setMessageApproval(session.id, messageId, storedMessage.approval);
      }
      if (workId)
        updateWork(workId, (work) => {
          work.sessionId = session.id;
          work.messageId = messageId;
          work.savedAt ??= new Date().toISOString();
        });
      return { messageId, replayed: false };
    })(),
  );
  if (!saved) return { status: 'suppressed' };
  const { messageId, replayed } = saved;
  if (replayed) return { status: 'delivered', messageId };
  recordTrackedDraft(session.id, messageId, workId);
  // Feed and Ideas replies are app data, never reminders for the user.
  if (isAppDataChat(session.session_key)) {
    skipWorkNotification(workId, 'not_requested');
    return { status: 'delivered', messageId };
  }
  // A run waiting on an approval rings like a turn that ended on one, never
  // with the prompt's text.
  if (storedMessage?.approval) {
    notifyWebSession(session.id, 'approval', storedMessage.approval.approvalId);
    return { status: 'delivered', messageId };
  }
  const delivery = notifyWebSession(
    session.id,
    'reminder',
    String(messageId),
    undefined,
    { phone: false },
  );
  const send = () =>
    alertPhones(
      delivery,
      source,
      session.id,
      session.agent_id,
      text,
      messageId,
      workId,
    )
      .then(() => skipWorkNotification(workId, 'not_requested'))
      .catch(() => {
        skipWorkNotification(workId, 'alert_unavailable');
        logger.warn('Phone alert unavailable; the reply remains in chat');
      });
  const noticeId = delivery?.notification.id;
  if (
    waitWhileAtComputer(
      delivery?.state.operatorId ?? webNotificationSessionOperator(session.id),
      noticeId ?? `${session.id}:reminder:${messageId}`,
      { noticeId, send },
    )
  )
    skipWorkNotification(workId, 'at_computer');
  else void send();
  return { status: 'delivered', messageId };
}
