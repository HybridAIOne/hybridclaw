/**
 * Which config values are secrets, and how a config is shown without them.
 *
 * A config that leaves the gateway (admin API, `/config`) carries a marker such
 * as `(hidden: email.password)` where a secret is set. A save puts the stored
 * value back for the marker or fails, so a marker is never stored. References
 * to stored secrets are no secrets and stay visible.
 *
 * NOT the log redactor (`security/redact.ts`), which searches free text for
 * anything that looks like a credential.
 */
const HIDDEN_PREFIX = '(hidden: ';

export const SECRET_INPUT_PATHS = [
  'ops.webApiToken',
  'ops.gatewayApiToken',
  'email.password',
  'imessage.password',
  'telegram.botToken',
  'threema.secret',
  'voice.twilio.authToken',
  'local.backends.vllm.apiKey',
] as const;

const SECRET_PATHS = [
  ...SECRET_INPUT_PATHS,
  'email.accounts.*.password',
  'local.endpoints.*.apiKey',
  'media.audio.models.*.headers.*',
  'media.audio.models.*.query.*',
  'slackWebhook.webhooks.*.webhookUrl',
  'discordWebhook.webhooks.*.webhookUrl',
  'mcpServers.*.env.*',
  'mcpServers.*.headers.*',
].map((secretPath) => secretPath.split('.'));

function describeEntry(entry: unknown): string {
  const { name, agentId, address, provider, model, baseUrl } = Object(entry);
  const parts = [agentId, address, provider, model, baseUrl].filter(Boolean);
  return name || parts.join(' ');
}

// A list entry goes by what tells it apart, not by its place: the list may have
// changed between the read and the save. Entries of one name are counted.
function entryName(container: object, key: string): string {
  if (!Array.isArray(container)) return key;
  const names = container.slice(0, Number(key) + 1).map(describeEntry);
  const name = names.at(-1);
  const count = names.filter((other) => other === name).length;
  return count > 1 ? `${name} #${count}` : name || key;
}

function replaceSecrets(
  value: unknown,
  segments: string[],
  replace: (value: string, marker: string) => string,
  trail: string[] = [],
): void {
  if (value === null || typeof value !== 'object') return;
  const container = value as Record<string, unknown>;
  const [segment, ...rest] = segments;
  const keys = segment === '*' ? Object.keys(container) : [segment];
  for (const key of keys) {
    if (!Object.hasOwn(container, key)) continue;
    const entry = container[key];
    const entryTrail = [...trail, entryName(container, key)];
    if (rest.length > 0) {
      replaceSecrets(entry, rest, replace, entryTrail);
    } else if (typeof entry === 'string' && entry) {
      container[key] = replace(
        entry,
        `${HIDDEN_PREFIX}${entryTrail.join('.')})`,
      );
    }
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function hideConfigSecrets<T>(config: T): T {
  const shown = clone(config);
  for (const segments of SECRET_PATHS) {
    replaceSecrets(shown, segments, (_secret, marker) => marker);
  }
  return shown;
}

/** Puts the stored values back where `next` still has their markers. */
export function restoreHiddenConfigSecrets<T>(next: T, stored: unknown): T {
  const restored = clone(next);
  const source = clone(stored);
  for (const segments of SECRET_PATHS) {
    // Per path pattern, so a marker cannot move a secret to another setting.
    const secrets = new Map<string, string | null>();
    replaceSecrets(source, segments, (secret, marker) => {
      // Dots in names can give two secrets one marker: it stands for neither.
      const isOther = secrets.has(marker) && secrets.get(marker) !== secret;
      secrets.set(marker, isOther ? null : secret);
      return secret;
    });
    replaceSecrets(restored, segments, (value, marker) => {
      if (!value.includes(HIDDEN_PREFIX)) return value;
      if (value === secrets.get(marker)) return value;
      const secret = secrets.get(value.trim());
      if (secret) return secret;
      const path = marker.slice(HIDDEN_PREFIX.length, -1);
      throw new Error(
        `${path}: enter the value. The "${HIDDEN_PREFIX}…)" in it does not stand for a stored one.`,
      );
    });
  }
  return restored;
}
