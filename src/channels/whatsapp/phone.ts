import {
  isWhatsAppJid,
  stripWhatsAppPrefix,
} from '@hybridclaw/shared/whatsapp-jid';
import { normalizePhoneNumber as normalizeE164PhoneNumber } from '../../utils/phone-number.js';

export { isWhatsAppJid };

const WHATSAPP_PHONE_USER_JID_RE =
  /^(\d+)(?::\d+)?@(s\.whatsapp\.net|hosted)$/i;
const WHATSAPP_LID_USER_JID_RE = /^(\d+)(?::\d+)?@(lid|hosted\.lid)$/i;

export function normalizePhoneNumber(raw: string): string | null {
  return normalizeE164PhoneNumber(stripWhatsAppPrefix(raw));
}

export function phoneToJid(phone: string): string | null {
  const normalized = normalizePhoneNumber(phone);
  if (!normalized) return null;
  return `${normalized.slice(1)}@s.whatsapp.net`;
}

export function canonicalizeWhatsAppUserJid(jid: string): string | null {
  const candidate = stripWhatsAppPrefix(jid);
  const phoneMatch = candidate.match(WHATSAPP_PHONE_USER_JID_RE);
  if (phoneMatch) {
    return `${phoneMatch[1]}@s.whatsapp.net`;
  }

  const lidMatch = candidate.match(WHATSAPP_LID_USER_JID_RE);
  if (lidMatch) {
    return `${lidMatch[1]}@lid`;
  }

  return null;
}

/** A message-tool target (JID, `whatsapp:` prefix, or phone number) as a JID. */
export function normalizeWhatsAppTarget(rawTarget: string): string | null {
  const withoutPrefix = stripWhatsAppPrefix(rawTarget);
  if (!withoutPrefix) return null;
  const canonicalJid = canonicalizeWhatsAppUserJid(withoutPrefix);
  if (canonicalJid) return canonicalJid;
  if (isWhatsAppJid(withoutPrefix)) return withoutPrefix;
  if (/[a-z]/i.test(withoutPrefix)) return null;
  return phoneToJid(withoutPrefix);
}
