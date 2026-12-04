/**
 * Authenticity envelope for gateway→agent IPC files, shared by the gateway
 * writer (src/infra/ipc.ts) and the agent reader (container/src/ipc.ts).
 *
 * The gateway holds a per-worker secret, delivers it once in the first stdin
 * payload (never on disk, never in env), and wraps every later `input.json` in
 * `{ v, mac, body }` where `mac = HMAC-SHA256(secret, purpose \0 body)`. The
 * agent verifies the mac against the secret it received on stdin, so a
 * follow-up written by anything that cannot read the secret — the agent's own
 * tools reaching the IPC directory — is rejected before it becomes a turn.
 *
 * Every MAC names its purpose from `IPC_MAC_PURPOSES`, so an envelope signed
 * for one kind of file (a steering note, a file-write receipt) never verifies
 * as another (a turn input), even when it is copied into that file's place.
 * The mac must be the exact lowercase hex the gateway writes.
 *
 * NOT the reply-file naming (ipc-output-files.js) and NOT the health probe:
 * health input carries only a liveness nonce and never drives a turn, so it is
 * not wrapped here.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const IPC_INPUT_AUTH_VERSION = 1;

/** The MAC domains. Distinct and NUL-free, so no two can share a mac. */
export const IPC_MAC_PURPOSES = {
  input: 'hybridclaw-ipc-input-v1',
  steerNote: 'hybridclaw-steer-note-v1',
  fileWriteReview: 'hybridclaw-file-write-review-v1',
} as const;

export type IpcMacPurpose =
  (typeof IPC_MAC_PURPOSES)[keyof typeof IPC_MAC_PURPOSES];

const CANONICAL_MAC_RE = /^[0-9a-f]{64}$/;

export type DecodedInput =
  | { status: 'ok'; body: string }
  | { status: 'incomplete' }
  | {
      status: 'rejected';
      reason: 'malformed' | 'no-secret' | 'bad-mac';
    };

/** A fresh per-worker secret. Kept in gateway memory and sent only via stdin. */
export function generateIpcAuthSecret(): string {
  return randomBytes(32).toString('hex');
}

function computeMac(
  secret: string,
  body: string,
  purpose: IpcMacPurpose,
): string {
  return createHmac('sha256', secret)
    .update(`${purpose}\0`, 'utf8')
    .update(body, 'utf8')
    .digest('hex');
}

/**
 * Wrap a serialized body in an authenticity envelope for `purpose`. `body` is
 * the exact JSON string the agent will parse, so the mac covers the exact bytes
 * and no re-serialization (with its key-ordering hazards) is needed to verify.
 */
export function encodeAuthenticatedInput(
  secret: string,
  body: string,
  purpose: IpcMacPurpose,
): string {
  return JSON.stringify({
    v: IPC_INPUT_AUTH_VERSION,
    mac: computeMac(secret, body, purpose),
    body,
  });
}

/**
 * Verify a raw `input.json` string. Returns:
 * - `{ status: 'ok', body }` — envelope authentic; `body` is the ContainerInput JSON.
 * - `{ status: 'incomplete' }` — not valid JSON yet (a torn read of an in-progress
 *   write); the caller should retry without deleting.
 * - `{ status: 'rejected', reason }` — a complete file that is not an authentic
 *   envelope; the caller should drop it. Fails closed when no secret is set.
 */
export function decodeAuthenticatedInput(
  secret: string,
  raw: string,
  purpose: IpcMacPurpose,
): DecodedInput {
  let envelope: { v?: unknown; mac?: unknown; body?: unknown } | null;
  try {
    envelope = JSON.parse(raw);
  } catch {
    return { status: 'incomplete' };
  }
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    envelope.v !== IPC_INPUT_AUTH_VERSION ||
    typeof envelope.mac !== 'string' ||
    !CANONICAL_MAC_RE.test(envelope.mac) ||
    typeof envelope.body !== 'string'
  ) {
    return { status: 'rejected', reason: 'malformed' };
  }
  if (!secret) {
    return { status: 'rejected', reason: 'no-secret' };
  }
  const expected = computeMac(secret, envelope.body, purpose);
  // Both are 64 lowercase hex chars here, so the decoded buffers are equal
  // length and the hex decoding is lossless.
  if (
    !timingSafeEqual(
      Buffer.from(envelope.mac, 'hex'),
      Buffer.from(expected, 'hex'),
    )
  ) {
    return { status: 'rejected', reason: 'bad-mac' };
  }
  return { status: 'ok', body: envelope.body };
}
