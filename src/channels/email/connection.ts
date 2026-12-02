import fs from 'node:fs/promises';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { DATA_DIR } from '../../config/config.js';
import type { RuntimeEmailConfig } from '../../config/runtime-config.js';
import { logger } from '../../logger.js';
import {
  describeExpectedTransportError,
  isExpectedTransportError,
} from '../../utils/transport-errors.js';

const INITIAL_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 60_000;
const EMAIL_CURSOR_STATE_DIR = path.join(DATA_DIR, 'email');
const EMAIL_CURSOR_STATE_VERSION = 1;
// Cursor seeding runs inside `channels email setup`, which platforms exec with
// their own deadline (e.g. sandbox provisioning) — fail fast rather than
// eating the caller's whole budget on an unreachable IMAP host.
const SEED_CONNECT_TIMEOUT_MS = 10_000;

export interface EmailFetchedMessage {
  folder: string;
  uid: number;
  raw: Buffer;
}

export interface EmailConnectionManager {
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

type EmailConnectionConfig = Pick<
  RuntimeEmailConfig,
  | 'address'
  | 'folders'
  | 'imapHost'
  | 'imapPort'
  | 'imapSecure'
  | 'pollIntervalMs'
>;

interface PersistedFolderCursorState {
  uidValidity: string | null;
  lastProcessedUid: number;
}

interface EmailConnectionErrorLike {
  code?: unknown;
}

function resolveFolders(folders: string[]): string[] {
  const resolved = folders
    .map((folder) => String(folder || '').trim())
    .filter(Boolean);
  return resolved.length > 0 ? [...new Set(resolved)] : ['INBOX'];
}

function resolveCursorStatePath(address: string): string {
  const encodedAddress = Buffer.from(
    String(address || '')
      .trim()
      .toLowerCase(),
  )
    .toString('base64url')
    .replace(/=+$/g, '');
  return path.join(
    EMAIL_CURSOR_STATE_DIR,
    `${encodedAddress || 'default'}-cursor-state.json`,
  );
}

function normalizeUidNext(value: unknown): number {
  const normalized = Math.max(1, Math.trunc(Number(value) || 1));
  return Number.isFinite(normalized) ? normalized : 1;
}

async function resolveMailboxStatus(
  client: ImapFlow,
  folder: string,
): Promise<{ uidNext: number; uidValidity: string | null }> {
  const status = await client.status(folder, {
    uidNext: true,
    uidValidity: true,
  });
  return {
    uidNext: normalizeUidNext(status.uidNext),
    uidValidity: normalizeUidValidity(status.uidValidity),
  };
}

function normalizeUidValidity(value: unknown): string | null {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  const normalized = String(value || '').trim();
  return normalized || null;
}

function normalizeLastProcessedUid(value: unknown): number {
  const normalized = Math.max(0, Math.trunc(Number(value) || 0));
  return Number.isFinite(normalized) ? normalized : 0;
}

function getEmailConnectionErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return '';
  }
  const code = (error as EmailConnectionErrorLike).code;
  return typeof code === 'string' ? code.toUpperCase() : '';
}

function formatReconnectDelay(delayMs: number): string {
  return `${Math.max(1, Math.ceil(delayMs / 1_000))}s`;
}

async function loadPersistedFolderCursorState(
  address: string,
): Promise<Map<string, PersistedFolderCursorState>> {
  const statePath = resolveCursorStatePath(address);
  try {
    const raw = await fs.readFile(statePath, 'utf8');
    const parsed = JSON.parse(raw) as {
      version?: number;
      folders?: Record<
        string,
        {
          uidValidity?: string | null;
          lastProcessedUid?: number;
        }
      >;
    };
    if (parsed.version !== EMAIL_CURSOR_STATE_VERSION || !parsed.folders) {
      return new Map();
    }
    return new Map(
      Object.entries(parsed.folders).map(([folder, state]) => [
        folder,
        {
          uidValidity: normalizeUidValidity(state?.uidValidity),
          lastProcessedUid: normalizeLastProcessedUid(state?.lastProcessedUid),
        },
      ]),
    );
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
    if (code === 'ENOENT') {
      return new Map();
    }
    logger.warn({ error, statePath }, 'Failed to read email cursor state');
    return new Map();
  }
}

async function savePersistedFolderCursorState(
  address: string,
  state: Map<string, PersistedFolderCursorState>,
): Promise<void> {
  const statePath = resolveCursorStatePath(address);
  const serialized = {
    version: EMAIL_CURSOR_STATE_VERSION,
    folders: Object.fromEntries(
      [...state.entries()].map(([folder, cursor]) => [
        folder,
        {
          uidValidity: cursor.uidValidity,
          lastProcessedUid: cursor.lastProcessedUid,
        },
      ]),
    ),
  };
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, JSON.stringify(serialized, null, 2));
}

export interface EmailCursorBaseline {
  folder: string;
  lastProcessedUid: number;
  seeded: boolean;
}

/**
 * Persist the current mailbox head as each folder's initial poll cursor.
 *
 * The poll loop only processes UIDs above its stored cursor, and when no
 * cursor exists it seeds one from the mailbox head on its own first poll — so
 * mail delivered between channel setup and that first poll was silently and
 * permanently skipped. Seeding at setup time moves the baseline to the moment
 * the channel is configured: everything delivered afterwards is processed no
 * matter when the gateway's poller comes up, while a reused mailbox's
 * pre-setup backlog stays unanswered. Folders that already have a cursor for
 * the mailbox's current UIDVALIDITY are left untouched so re-running setup
 * neither skips nor re-processes mail.
 */
export async function seedEmailFolderCursors(
  config: Pick<
    RuntimeEmailConfig,
    'address' | 'folders' | 'imapHost' | 'imapPort' | 'imapSecure'
  >,
  password: string,
): Promise<EmailCursorBaseline[]> {
  const folders = resolveFolders(config.folders);
  const client = new ImapFlow({
    host: config.imapHost,
    port: config.imapPort,
    secure: config.imapSecure,
    auth: {
      user: config.address,
      pass: password,
    },
    logger: false,
    connectionTimeout: SEED_CONNECT_TIMEOUT_MS,
    greetingTimeout: SEED_CONNECT_TIMEOUT_MS,
  });
  await client.connect();
  try {
    const persisted = await loadPersistedFolderCursorState(config.address);
    const baselines: EmailCursorBaseline[] = [];
    let changed = false;
    for (const folder of folders) {
      const mailboxStatus = await resolveMailboxStatus(client, folder);
      const existing = persisted.get(folder);
      if (existing && existing.uidValidity === mailboxStatus.uidValidity) {
        baselines.push({
          folder,
          lastProcessedUid: existing.lastProcessedUid,
          seeded: false,
        });
        continue;
      }
      const lastProcessedUid = mailboxStatus.uidNext - 1;
      persisted.set(folder, {
        uidValidity: mailboxStatus.uidValidity,
        lastProcessedUid,
      });
      changed = true;
      baselines.push({ folder, lastProcessedUid, seeded: true });
    }
    if (changed) {
      await savePersistedFolderCursorState(config.address, persisted);
    }
    return baselines;
  } finally {
    await client.logout().catch(() => {});
  }
}

export function createEmailConnectionManager(
  config: EmailConnectionConfig,
  password: string,
  onNewMessages: (messages: EmailFetchedMessage[]) => Promise<void>,
): EmailConnectionManager {
  const childLogger = logger.child({ channel: 'email' });
  const folders = resolveFolders(config.folders);
  const persistedCursorState = new Map<string, PersistedFolderCursorState>();

  let client: ImapFlow | null = null;
  // The run started by start(), null while stopped. Client handlers and an
  // in-flight connect check their own run, so stop→start never lets a
  // superseded connect install its client into the new run.
  let activeRun: symbol | null = null;
  let reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let connecting: { run: symbol; promise: Promise<void> } | null = null;
  let stateLoaded = false;

  const clearPollTimer = (): void => {
    if (!pollTimer) return;
    clearTimeout(pollTimer);
    pollTimer = null;
  };

  const clearReconnectTimer = (): void => {
    if (!reconnectTimer) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  };

  const closeClient = async (): Promise<void> => {
    const activeClient = client;
    client = null;
    if (!activeClient) return;
    activeClient.removeAllListeners('close');
    activeClient.removeAllListeners('error');
    activeClient.on('error', (error) => {
      if (isExpectedTransportError(error)) {
        childLogger.debug(
          {
            code: getEmailConnectionErrorCode(error) || undefined,
            host: config.imapHost,
          },
          `${describeExpectedTransportError(error, 'Email IMAP', config.imapHost)} Ignoring error from closing client.`,
        );
        return;
      }
      childLogger.warn(
        { error, host: config.imapHost },
        'Email IMAP client emitted an error while closing',
      );
    });
    await activeClient.logout().catch((error) => {
      if (
        error &&
        typeof error === 'object' &&
        String((error as EmailConnectionErrorLike).code || '') ===
          'NoConnection'
      ) {
        return;
      }
      childLogger.debug({ error }, 'Email IMAP logout failed');
    });
  };

  const scheduleReconnect = (reason: string, error?: unknown): void => {
    clearPollTimer();
    void closeClient();
    if (!activeRun || reconnectTimer) return;

    const delayMs = reconnectDelayMs;
    reconnectDelayMs = Math.min(reconnectDelayMs * 2, MAX_RECONNECT_DELAY_MS);
    if (error && isExpectedTransportError(error)) {
      childLogger.warn(
        {
          delayMs,
          reason,
          code: getEmailConnectionErrorCode(error) || undefined,
          host: config.imapHost,
        },
        `${describeExpectedTransportError(error, 'Email IMAP', config.imapHost)} Retrying connection in ${formatReconnectDelay(delayMs)}.`,
      );
    } else if (error) {
      childLogger.error(
        { err: error, delayMs, reason },
        `Email IMAP reconnect scheduled in ${formatReconnectDelay(delayMs)}.`,
      );
    } else if (reason === 'client-closed') {
      childLogger.warn(
        { delayMs, reason, host: config.imapHost },
        `Email IMAP connection closed. Retrying connection in ${formatReconnectDelay(delayMs)}.`,
      );
    } else if (reason === 'missing-client') {
      childLogger.warn(
        { delayMs, reason, host: config.imapHost },
        `Email IMAP client is unavailable. Retrying connection in ${formatReconnectDelay(delayMs)}.`,
      );
    } else {
      childLogger.warn(
        { delayMs, reason, host: config.imapHost },
        `Email IMAP reconnect scheduled in ${formatReconnectDelay(delayMs)}.`,
      );
    }
    const run = activeRun;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect(run).catch(() => {});
    }, delayMs);
  };

  const scheduleNextPoll = (): void => {
    if (!activeRun || pollTimer) return;
    pollTimer = setTimeout(
      () => {
        pollTimer = null;
        void pollInbox();
      },
      Math.max(1_000, config.pollIntervalMs),
    );
  };

  const initializeFolders = async (): Promise<void> => {
    const activeClient = client;
    if (!activeClient) return;
    if (!stateLoaded) {
      const loadedState = await loadPersistedFolderCursorState(config.address);
      for (const [folder, cursor] of loadedState.entries()) {
        persistedCursorState.set(folder, cursor);
      }
      stateLoaded = true;
    }

    for (const folder of folders) {
      const lock = await activeClient.getMailboxLock(folder);
      lock.release();
    }
  };

  const fetchOneMessage = async (
    folder: string,
    uid: number,
  ): Promise<EmailFetchedMessage | null> => {
    const activeClient = client;
    if (!activeClient) return null;

    for await (const message of activeClient.fetch(
      [uid],
      { source: true },
      { uid: true },
    )) {
      if (!Buffer.isBuffer(message.source)) continue;
      return {
        folder,
        uid: message.uid,
        raw: message.source,
      };
    }
    return null;
  };

  const pollFolder = async (folder: string): Promise<void> => {
    const activeClient = client;
    if (!activeClient) return;

    const lock = await activeClient.getMailboxLock(folder);
    try {
      const mailboxStatus = await resolveMailboxStatus(activeClient, folder);
      const uidValidity = mailboxStatus.uidValidity;
      const storedCursor = persistedCursorState.get(folder);
      const compatibleStoredCursor =
        storedCursor && storedCursor.uidValidity === uidValidity
          ? storedCursor
          : null;
      let lastProcessedUid = compatibleStoredCursor
        ? compatibleStoredCursor.lastProcessedUid
        : 0;

      const maxKnownUid = mailboxStatus.uidNext - 1;
      if (!compatibleStoredCursor) {
        persistedCursorState.set(folder, {
          uidValidity,
          lastProcessedUid: maxKnownUid,
        });
        await savePersistedFolderCursorState(
          config.address,
          persistedCursorState,
        );
        return;
      }
      if (maxKnownUid <= lastProcessedUid) {
        if (
          !storedCursor ||
          storedCursor.uidValidity !== uidValidity ||
          storedCursor.lastProcessedUid !== lastProcessedUid
        ) {
          persistedCursorState.set(folder, {
            uidValidity,
            lastProcessedUid,
          });
          await savePersistedFolderCursorState(
            config.address,
            persistedCursorState,
          );
        }
        return;
      }

      const allUids =
        (await activeClient.search(
          { uid: `${lastProcessedUid + 1}:*` },
          { uid: true },
        )) || [];
      const pending = [...new Set(allUids)]
        .filter((uid) => uid > lastProcessedUid)
        .sort((left, right) => left - right);
      if (pending.length === 0) {
        const nextLastProcessedUid = Math.max(lastProcessedUid, maxKnownUid);
        if (
          !storedCursor ||
          storedCursor.uidValidity !== uidValidity ||
          storedCursor.lastProcessedUid !== nextLastProcessedUid
        ) {
          persistedCursorState.set(folder, {
            uidValidity,
            lastProcessedUid: nextLastProcessedUid,
          });
          await savePersistedFolderCursorState(
            config.address,
            persistedCursorState,
          );
        }
        return;
      }

      for (const uid of pending) {
        const message = await fetchOneMessage(folder, uid);
        if (!message) {
          lastProcessedUid = uid;
          persistedCursorState.set(folder, {
            uidValidity,
            lastProcessedUid,
          });
          await savePersistedFolderCursorState(
            config.address,
            persistedCursorState,
          );
          continue;
        }

        await onNewMessages([message]);
        lastProcessedUid = uid;
        persistedCursorState.set(folder, {
          uidValidity,
          lastProcessedUid,
        });
        await savePersistedFolderCursorState(
          config.address,
          persistedCursorState,
        );
        try {
          await activeClient.messageFlagsAdd([uid], ['\\Seen'], { uid: true });
        } catch (error) {
          childLogger.warn(
            { error, folder, uid },
            'Failed to mark processed email as seen',
          );
        }
      }
    } finally {
      lock.release();
    }
  };

  const pollInbox = async (): Promise<void> => {
    if (!activeRun) return;

    try {
      if (!client) {
        scheduleReconnect('missing-client');
        return;
      }
      for (const folder of folders) {
        await pollFolder(folder);
      }
      reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
      scheduleNextPoll();
    } catch (error) {
      scheduleReconnect('poll-error', error);
    }
  };

  // `initial` is the connect start() awaits: an unexpected failure there
  // (bad credentials, TLS misconfiguration) rejects start() without
  // scheduling retries, so a rejected login is not replayed until lockout.
  const connect = async (run: symbol, initial = false): Promise<void> => {
    const pending = connecting;
    if (pending?.run === run) return pending.promise;
    if (pending) await pending.promise.catch(() => {});
    if (activeRun !== run) return;

    const promise = (async () => {
      const nextClient = new ImapFlow({
        host: config.imapHost,
        port: config.imapPort,
        secure: config.imapSecure,
        auth: {
          user: config.address,
          pass: password,
        },
        logger: false,
      });

      nextClient.on('close', () => {
        if (activeRun !== run) return;
        scheduleReconnect('client-closed');
      });
      nextClient.on('error', (error) => {
        if (activeRun !== run) return;
        scheduleReconnect('client-error', error);
      });

      await nextClient.connect();
      if (activeRun !== run) {
        await nextClient.logout().catch(() => {});
        return;
      }

      client = nextClient;
      reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
      await initializeFolders();
      await pollInbox();
    })()
      .catch((error) => {
        const expected = isExpectedTransportError(error);
        if (initial && !expected) throw error;
        if (activeRun === run) scheduleReconnect('connect-error', error);
        if (!expected) throw error;
      })
      .finally(() => {
        if (connecting?.promise === promise) connecting = null;
      });
    connecting = { run, promise };

    await promise;
  };

  const resetRun = async (): Promise<void> => {
    activeRun = null;
    clearPollTimer();
    clearReconnectTimer();
    persistedCursorState.clear();
    stateLoaded = false;
    await closeClient();
  };

  return {
    async start(): Promise<void> {
      if (activeRun) return;
      const run = Symbol('email-connection-run');
      activeRun = run;
      try {
        await connect(run, true);
      } catch (error) {
        if (activeRun === run) await resetRun();
        throw error;
      }
    },
    async stop(): Promise<void> {
      if (!activeRun) return;
      await resetRun();
    },
  };
}
