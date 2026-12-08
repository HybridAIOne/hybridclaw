/**
 * Human-readable facts from the exact pending call, independent of the short
 * command preview. Mailbox classification and the review card use the same fields.
 * Credentials and attachment bytes are not part of the review transport.
 */
import { normalizeEmailAddress } from '@hybridclaw/shared/email-address';
import { isRecord } from '@hybridclaw/shared/primitive-values';
import { isWhatsAppJid } from '@hybridclaw/shared/whatsapp-jid';
import {
  normalizeMessageToolAction,
  resolveDiscordMessageExplicitChannelTarget,
} from './message-tool-actions.js';
import { getPluginToolDefinition } from './plugin-tools.js';
import {
  INBOX_CLEANUP_TOOL,
  inboxCleanupReview,
} from './tools/inbox-cleanup.js';

let emailSender: string | undefined;

/** The address the gateway's email channel sends from for this agent. */
export function setApprovalEmailSender(address: string | undefined): void {
  emailSender = address?.trim() || undefined;
}

const MESSAGE_TARGET_KEYS = [
  'channelId',
  'channel',
  'to',
  'target',
  'user',
  'username',
  'userId',
  'memberId',
] as const;
function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

// A Discord channel is also spelled `<#id>`, `channel:id` or `discord:id`.
function channelKey(value: string): string {
  return value
    .replace(/^<#(\d+)>$/, '$1')
    .replace(/^(?:channel|discord):(\d+)$/i, '$1');
}

/** Who a message-tool call names besides the conversation's own channel. */
export function messageToolOutsideTarget(
  args: Record<string, unknown>,
  currentChannelId: string | undefined,
): string | undefined {
  const current = currentChannelId ? channelKey(currentChannelId) : undefined;
  for (const key of MESSAGE_TARGET_KEYS) {
    const value = stringValue(args[key]);
    if (value && channelKey(value) !== current) return value;
  }
  return undefined;
}

function stringList(value: unknown): string[] | undefined {
  const list = (Array.isArray(value) ? value : [value])
    .map(stringValue)
    .filter((item): item is string => Boolean(item));
  return list.length ? list : undefined;
}

// The same fields the message tool reads for an email send, in the shape the
// phone's email card reads for connector sends.
export function messageEmailReview(args: Record<string, unknown>) {
  if (normalizeMessageToolAction(args.action) !== 'send') return undefined;
  const target = resolveDiscordMessageExplicitChannelTarget(args);
  if (isWhatsAppJid(target)) return undefined;
  const to = normalizeEmailAddress(target.replace(/^email:/i, ''));
  if (!to) return undefined;
  const subject = stringValue(args.subject) ?? stringValue(args.title);
  const body =
    stringValue(args.content) ??
    stringValue(args.text) ??
    stringValue(args.message);
  const file = ['filePath', 'attachmentPath', 'mediaPath', 'imagePath', 'file']
    .map((key) => stringValue(args[key]))
    .find(Boolean);
  const cc = stringList(args.cc);
  const bcc = stringList(args.bcc);
  return {
    transport: 'email',
    ...(emailSender ? { from: emailSender } : {}),
    to: [to],
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
    ...(subject ? { subject } : {}),
    ...(body ? { body } : {}),
    ...(file ? { attachments: [file] } : {}),
  };
}

function isPluginMailbox(toolName: string): boolean {
  return (
    toolName === 'send_email' ||
    getPluginToolDefinition(toolName)?.emailSender !== undefined
  );
}

export function mailboxSendReview(
  toolName: string,
  args: Record<string, unknown>,
) {
  if (toolName === 'message') return messageEmailReview(args);
  if (!isPluginMailbox(toolName)) return undefined;
  const from = getPluginToolDefinition(toolName)?.emailSender;
  return {
    ...project(args),
    transport: 'email',
    from,
    to: stringList(args.to) ?? [],
    subject: stringValue(args.subject),
  };
}

const scalarFields = [
  'account',
  'subject',
  'content_type',
  'file_name',
  'filename',
  'name',
  'file_id',
  'fileId',
  'path',
  'file_path',
  'email',
  'emailAddress',
  'recipient',
  'role',
  'type',
  'destination',
  'url',
] as const;

function address(value: unknown): unknown {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(address);
  if (!isRecord(value)) return null;
  if (isRecord(value.emailAddress))
    return { emailAddress: address(value.emailAddress) };
  return typeof value.address === 'string' ? { address: value.address } : null;
}

function project(args: Record<string, unknown>): Record<string, unknown> {
  const review: Record<string, unknown> = {};
  for (const key of scalarFields) {
    if (typeof args[key] === 'string') review[key] = args[key];
  }
  for (const key of [
    'from',
    'to',
    'cc',
    'bcc',
    'toRecipients',
    'ccRecipients',
    'bccRecipients',
  ]) {
    if (key in args) review[key] = address(args[key]);
  }
  if (typeof args.body === 'string') review.body = args.body;
  else if (isRecord(args.body) && typeof args.body.content === 'string') {
    review.body = {
      content: args.body.content,
      ...(typeof args.body.contentType === 'string'
        ? { contentType: args.body.contentType }
        : {}),
    };
  }
  if (Array.isArray(args.attachments)) {
    review.attachments = args.attachments.map((item) => {
      if (typeof item === 'string') return item;
      const attachment: Record<string, unknown> = {};
      if (isRecord(item)) {
        for (const key of ['name', 'filename', 'path', 'contentType']) {
          if (typeof item[key] === 'string') attachment[key] = item[key];
        }
        if (
          typeof item.size === 'number' &&
          Number.isFinite(item.size) &&
          item.size >= 0
        )
          attachment.size = item.size;
      }
      return attachment;
    });
  }
  if (isRecord(args.permission)) {
    const permission: Record<string, unknown> = {};
    for (const key of ['emailAddress', 'role', 'type']) {
      if (typeof args.permission[key] === 'string')
        permission[key] = args.permission[key];
    }
    review.permission = permission;
  }
  return review;
}

export function approvalReviewArguments(
  toolName: string,
  argsJson: string,
  description?: string,
): string | undefined {
  if (toolName === INBOX_CLEANUP_TOOL) return inboxCleanupReview(argsJson);
  if (toolName === 'bash') {
    // The whole command, verbatim, since the preview is cut short. The model's
    // description travels beside it, labelled, so a card can word its own ask.
    try {
      const args: unknown = JSON.parse(argsJson);
      const command = isRecord(args) ? stringValue(args.command) : undefined;
      return command
        ? bounded({ command, ...(description ? { description } : {}) })
        : undefined;
    } catch {
      return undefined;
    }
  }
  if (toolName === 'message' || isPluginMailbox(toolName)) {
    try {
      const args: unknown = JSON.parse(argsJson);
      const review = isRecord(args)
        ? mailboxSendReview(toolName, args)
        : undefined;
      return review ? bounded(review) : undefined;
    } catch {
      return undefined;
    }
  }
  // Only connector calls have these field semantics; never reinterpret shell/browser inputs.
  if (
    !toolName.includes('__') &&
    !['outlook_send_mail', 'send_mail', 'sendmail'].includes(toolName)
  )
    return undefined;
  try {
    const args: unknown = JSON.parse(argsJson);
    if (!isRecord(args)) return undefined;
    const review = project(args);
    if (isRecord(args.message)) review.message = project(args.message);
    if (!Object.keys(review).length) return undefined;
    return bounded(review);
  } catch {
    return undefined;
  }
}

function bounded(review: Record<string, unknown>): string | undefined {
  const encoded = JSON.stringify(review);
  // 256 KiB keeps the phone's review bounded without ever cutting a message in half.
  return Buffer.byteLength(encoded, 'utf8') <= 262_144 ? encoded : undefined;
}
