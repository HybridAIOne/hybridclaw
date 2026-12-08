/** WhatsApp address forms used by channel routing and message approval. */
const WHATSAPP_PREFIX_RE = /^whatsapp:/i;
const WHATSAPP_USER_JID_RE =
  /^(\d+)(?::\d+)?@(s\.whatsapp\.net|lid|hosted|hosted\.lid)$/i;
const WHATSAPP_GROUP_JID_RE = /^[0-9]+(?:-[0-9]+)*@g\.us$/i;

export function stripWhatsAppPrefix(value: string): string {
  return String(value || '')
    .trim()
    .replace(WHATSAPP_PREFIX_RE, '')
    .trim();
}

export function isWhatsAppJid(channelId: string): boolean {
  const candidate = stripWhatsAppPrefix(channelId);
  return (
    WHATSAPP_USER_JID_RE.test(candidate) ||
    WHATSAPP_GROUP_JID_RE.test(candidate)
  );
}
