import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const BASE_EMAIL_CONFIG = {
  enabled: true,
  imapHost: 'imap.example.com',
  imapPort: 993,
  imapSecure: true,
  smtpHost: 'smtp.example.com',
  smtpPort: 587,
  smtpSecure: false,
  address: 'agent@example.com',
  pollIntervalMs: 30_000,
  folders: ['INBOX'],
  allowFrom: ['*'],
  textChunkLimit: 50_000,
  mediaMaxMb: 20,
};

const makeTempDir = useTempDir();

useCleanMocks({
  restoreAllMocks: true,
  resetModules: true,
  unmock: ['imapflow', '../src/config/config.js', '../src/logger.ts'],
});

describe('email connection manager', () => {
  test('seeds a missing cursor from the current mailbox head and only processes later UIDs', async () => {
    const dataDir = makeTempDir('hybridclaw-email-connection-');

    let mailboxUids = [1, 2];
    let uidNext = 3;
    const processedUids: number[] = [];
    const search = vi.fn(async () => [...mailboxUids]);
    const status = vi.fn(async (folder: string) => ({
      path: folder,
      uidNext,
      uidValidity: 1n,
    }));
    const messageFlagsAdd = vi.fn(async () => true);
    const fetch = vi.fn(async function* (uids: number[]) {
      for (const uid of uids) {
        yield {
          uid,
          source: Buffer.from(`raw-${uid}`, 'utf8'),
        };
      }
    });

    vi.doMock('../src/config/config.js', () => ({
      DATA_DIR: dataDir,
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        mailbox = {
          path: 'INBOX',
          uidNext,
          uidValidity: 1n,
        };
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        close = vi.fn(() => {});
        removeAllListeners = vi.fn(() => {});
        on = vi.fn(() => this);
        getMailboxLock = vi.fn(async (folder: string) => {
          this.mailbox = {
            path: folder,
            uidNext,
            uidValidity: 1n,
          };
          return {
            release: vi.fn(),
          };
        });
        status = status;
        search = search;
        fetch = fetch;
        messageFlagsAdd = messageFlagsAdd;
      },
    }));

    const { createEmailConnectionManager } = await import(
      '../src/channels/email/connection.js'
    );

    const runManager = async () => {
      const manager = createEmailConnectionManager(
        BASE_EMAIL_CONFIG,
        'secret',
        async (messages) => {
          for (const message of messages) {
            processedUids.push(message.uid);
          }
        },
      );
      await manager.start();
      await manager.stop();
    };

    await runManager();

    expect(search).not.toHaveBeenCalled();
    expect(processedUids).toEqual([]);
    expect(messageFlagsAdd).not.toHaveBeenCalled();

    processedUids.length = 0;
    await runManager();
    expect(processedUids).toEqual([]);

    mailboxUids = [1, 2, 3];
    uidNext = 4;
    await runManager();
    expect(processedUids).toEqual([3]);
    expect(search).toHaveBeenCalledWith({ uid: '3:*' }, { uid: true });
    expect(messageFlagsAdd).toHaveBeenCalledTimes(1);
    expect(messageFlagsAdd).toHaveBeenCalledWith([3], ['\\Seen'], {
      uid: true,
    });
  });

  test('resumes from a saved cursor and processes messages that arrived while offline', async () => {
    const dataDir = makeTempDir('hybridclaw-email-connection-');

    const cursorStatePath = path.join(
      dataDir,
      'email',
      `${Buffer.from(BASE_EMAIL_CONFIG.address).toString('base64url').replace(/=+$/g, '')}-cursor-state.json`,
    );
    fs.mkdirSync(path.dirname(cursorStatePath), { recursive: true });
    fs.writeFileSync(
      cursorStatePath,
      JSON.stringify(
        {
          version: 1,
          folders: {
            INBOX: {
              uidValidity: '1',
              lastProcessedUid: 1,
            },
          },
        },
        null,
        2,
      ),
    );

    const processedUids: number[] = [];
    const search = vi.fn(async () => [1, 2, 3]);
    const status = vi.fn(async (folder: string) => ({
      path: folder,
      uidNext: 4,
      uidValidity: 1n,
    }));
    const messageFlagsAdd = vi.fn(async () => true);
    const fetch = vi.fn(async function* (uids: number[]) {
      for (const uid of uids) {
        yield {
          uid,
          source: Buffer.from(`raw-${uid}`, 'utf8'),
        };
      }
    });

    vi.doMock('../src/config/config.js', () => ({
      DATA_DIR: dataDir,
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        mailbox = {
          path: 'INBOX',
          uidNext: 4,
          uidValidity: 1n,
        };
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        close = vi.fn(() => {});
        removeAllListeners = vi.fn(() => {});
        on = vi.fn(() => this);
        getMailboxLock = vi.fn(async (folder: string) => {
          this.mailbox = {
            path: folder,
            uidNext: 4,
            uidValidity: 1n,
          };
          return {
            release: vi.fn(),
          };
        });
        status = status;
        search = search;
        fetch = fetch;
        messageFlagsAdd = messageFlagsAdd;
      },
    }));

    const { createEmailConnectionManager } = await import(
      '../src/channels/email/connection.js'
    );
    const manager = createEmailConnectionManager(
      BASE_EMAIL_CONFIG,
      'secret',
      async (messages) => {
        for (const message of messages) {
          processedUids.push(message.uid);
        }
      },
    );

    await manager.start();
    await manager.stop();

    expect(search).toHaveBeenCalledWith({ uid: '2:*' }, { uid: true });
    expect(processedUids).toEqual([2, 3]);
    expect(messageFlagsAdd).toHaveBeenNthCalledWith(1, [2], ['\\Seen'], {
      uid: true,
    });
    expect(messageFlagsAdd).toHaveBeenNthCalledWith(2, [3], ['\\Seen'], {
      uid: true,
    });
  });

  test('does not trust stale mailbox uidNext when polling for later UIDs', async () => {
    const dataDir = makeTempDir('hybridclaw-email-connection-');

    const cursorStatePath = path.join(
      dataDir,
      'email',
      `${Buffer.from(BASE_EMAIL_CONFIG.address).toString('base64url').replace(/=+$/g, '')}-cursor-state.json`,
    );
    fs.mkdirSync(path.dirname(cursorStatePath), { recursive: true });
    fs.writeFileSync(
      cursorStatePath,
      JSON.stringify(
        {
          version: 1,
          folders: {
            INBOX: {
              uidValidity: '1',
              lastProcessedUid: 3,
            },
          },
        },
        null,
        2,
      ),
    );

    const processedUids: number[] = [];
    const search = vi.fn(async () => [4]);
    const status = vi.fn(async (folder: string) => ({
      path: folder,
      uidNext: 5,
      uidValidity: 1n,
    }));
    const messageFlagsAdd = vi.fn(async () => true);
    const fetch = vi.fn(async function* (uids: number[]) {
      for (const uid of uids) {
        yield {
          uid,
          source: Buffer.from(`raw-${uid}`, 'utf8'),
        };
      }
    });

    vi.doMock('../src/config/config.js', () => ({
      DATA_DIR: dataDir,
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        mailbox = {
          path: 'INBOX',
          uidNext: 4,
          uidValidity: 1n,
        };
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        close = vi.fn(() => {});
        removeAllListeners = vi.fn(() => {});
        on = vi.fn(() => this);
        getMailboxLock = vi.fn(async (folder: string) => {
          this.mailbox = {
            path: folder,
            uidNext: 4,
            uidValidity: 1n,
          };
          return {
            release: vi.fn(),
          };
        });
        status = status;
        search = search;
        fetch = fetch;
        messageFlagsAdd = messageFlagsAdd;
      },
    }));

    const { createEmailConnectionManager } = await import(
      '../src/channels/email/connection.js'
    );
    const manager = createEmailConnectionManager(
      BASE_EMAIL_CONFIG,
      'secret',
      async (messages) => {
        for (const message of messages) {
          processedUids.push(message.uid);
        }
      },
    );

    await manager.start();
    await manager.stop();

    expect(status).toHaveBeenCalledWith('INBOX', {
      uidNext: true,
      uidValidity: true,
    });
    expect(search).toHaveBeenCalledWith({ uid: '4:*' }, { uid: true });
    expect(processedUids).toEqual([4]);
    expect(messageFlagsAdd).toHaveBeenCalledWith([4], ['\\Seen'], {
      uid: true,
    });
  });

  test('skips UID search when fresh mailbox status shows no new mail', async () => {
    const dataDir = makeTempDir('hybridclaw-email-connection-');

    const cursorStatePath = path.join(
      dataDir,
      'email',
      `${Buffer.from(BASE_EMAIL_CONFIG.address).toString('base64url').replace(/=+$/g, '')}-cursor-state.json`,
    );
    fs.mkdirSync(path.dirname(cursorStatePath), { recursive: true });
    fs.writeFileSync(
      cursorStatePath,
      JSON.stringify(
        {
          version: 1,
          folders: {
            INBOX: {
              uidValidity: '1',
              lastProcessedUid: 3,
            },
          },
        },
        null,
        2,
      ),
    );

    const processedUids: number[] = [];
    const search = vi.fn(async () => [4]);
    const status = vi.fn(async (folder: string) => ({
      path: folder,
      uidNext: 4,
      uidValidity: 1n,
    }));
    const messageFlagsAdd = vi.fn(async () => true);

    vi.doMock('../src/config/config.js', () => ({
      DATA_DIR: dataDir,
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        mailbox = {
          path: 'INBOX',
          uidNext: 4,
          uidValidity: 1n,
        };
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        close = vi.fn(() => {});
        removeAllListeners = vi.fn(() => {});
        on = vi.fn(() => this);
        getMailboxLock = vi.fn(async (folder: string) => {
          this.mailbox = {
            path: folder,
            uidNext: 4,
            uidValidity: 1n,
          };
          return {
            release: vi.fn(),
          };
        });
        status = status;
        search = search;
        fetch = vi.fn(async function* () {});
        messageFlagsAdd = messageFlagsAdd;
      },
    }));

    const { createEmailConnectionManager } = await import(
      '../src/channels/email/connection.js'
    );
    const manager = createEmailConnectionManager(
      BASE_EMAIL_CONFIG,
      'secret',
      async (messages) => {
        for (const message of messages) {
          processedUids.push(message.uid);
        }
      },
    );

    await manager.start();
    await manager.stop();

    expect(status).toHaveBeenCalledWith('INBOX', {
      uidNext: true,
      uidValidity: true,
    });
    expect(search).not.toHaveBeenCalled();
    expect(processedUids).toEqual([]);
    expect(messageFlagsAdd).not.toHaveBeenCalled();
  });

  test('keeps expected DNS failures local and logs a readable reconnect warning', async () => {
    const dataDir = makeTempDir('hybridclaw-email-connection-');
    const childLogger = {
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    };
    const connectError = Object.assign(
      new Error('getaddrinfo ENOTFOUND mx.hybridclaw.io'),
      {
        code: 'ENOTFOUND',
        hostname: 'mx.hybridclaw.io',
        syscall: 'getaddrinfo',
      },
    );

    vi.doMock('../src/config/config.js', () => ({
      DATA_DIR: dataDir,
    }));
    vi.doMock('../src/logger.ts', () => ({
      logger: {
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        child: vi.fn(() => childLogger),
      },
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        connect = vi.fn(async () => {
          throw connectError;
        });
        logout = vi.fn(async () => {});
        close = vi.fn(() => {});
        removeAllListeners = vi.fn(() => {});
        on = vi.fn(() => this);
      },
    }));

    const { createEmailConnectionManager } = await import(
      '../src/channels/email/connection.js'
    );
    const manager = createEmailConnectionManager(
      {
        ...BASE_EMAIL_CONFIG,
        imapHost: 'mx.hybridclaw.io',
      },
      'secret',
      async () => {},
    );

    await expect(manager.start()).resolves.toBeUndefined();
    await manager.stop();

    expect(childLogger.error).not.toHaveBeenCalled();
    expect(childLogger.warn).toHaveBeenCalledWith(
      {
        delayMs: 1_000,
        reason: 'connect-error',
        code: 'ENOTFOUND',
        host: 'mx.hybridclaw.io',
      },
      'Email IMAP DNS lookup failed for mx.hybridclaw.io. Retrying connection in 1s.',
    );
  });

  test('keeps IMAP shutdown socket errors local after scheduling reconnect', async () => {
    const dataDir = makeTempDir('hybridclaw-email-connection-');
    const childLogger = {
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    };
    const clients: Array<{
      emit: (eventName: string, error: unknown) => boolean;
      listenerCount: (eventName: string) => number;
    }> = [];
    const timeoutError = Object.assign(new Error('Socket timeout'), {
      code: 'ETIMEOUT',
    });
    const resetError = Object.assign(new Error('read ECONNRESET'), {
      code: 'ECONNRESET',
      errno: -54,
      syscall: 'read',
    });

    vi.doMock('../src/config/config.js', () => ({
      DATA_DIR: dataDir,
    }));
    vi.doMock('../src/logger.ts', () => ({
      logger: {
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        child: vi.fn(() => childLogger),
      },
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class extends EventEmitter {
        mailbox = {
          path: 'INBOX',
          uidNext: 1,
          uidValidity: 1n,
        };
        constructor() {
          super();
          clients.push(this);
        }
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        getMailboxLock = vi.fn(async (folder: string) => {
          this.mailbox = {
            path: folder,
            uidNext: 1,
            uidValidity: 1n,
          };
          return {
            release: vi.fn(),
          };
        });
        status = vi.fn(async (folder: string) => ({
          path: folder,
          uidNext: 1,
          uidValidity: 1n,
        }));
        search = vi.fn(async () => []);
        fetch = vi.fn(async function* () {});
        messageFlagsAdd = vi.fn(async () => true);
      },
    }));

    const { createEmailConnectionManager } = await import(
      '../src/channels/email/connection.js'
    );
    const manager = createEmailConnectionManager(
      BASE_EMAIL_CONFIG,
      'secret',
      async () => {},
    );

    await manager.start();
    expect(clients).toHaveLength(1);

    const imapClient = clients[0];
    imapClient.emit('error', timeoutError);

    expect(() => imapClient.emit('error', resetError)).not.toThrow();
    expect(imapClient.listenerCount('error')).toBe(1);
    await manager.stop();

    expect(childLogger.error).not.toHaveBeenCalled();
    expect(childLogger.warn).toHaveBeenCalledWith(
      {
        delayMs: 1_000,
        reason: 'client-error',
        code: 'ETIMEOUT',
        host: 'imap.example.com',
      },
      'Email IMAP connection to imap.example.com timed out. Retrying connection in 1s.',
    );
    expect(childLogger.debug).toHaveBeenCalledWith(
      {
        code: 'ECONNRESET',
        host: 'imap.example.com',
      },
      'Email IMAP connection to imap.example.com was reset. Ignoring error from closing client.',
    );
  });

  test('a rejected initial login neither retries nor blocks a later start', async () => {
    vi.useFakeTimers();
    try {
      const dataDir = makeTempDir('hybridclaw-email-connection-');
      const childLogger = {
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
      };
      const connectError = new Error('Authentication failed');
      const connect = vi.fn(async () => {
        throw connectError;
      });

      vi.doMock('../src/config/config.js', () => ({
        DATA_DIR: dataDir,
      }));
      vi.doMock('../src/logger.ts', () => ({
        logger: {
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
          child: vi.fn(() => childLogger),
        },
      }));
      vi.doMock('imapflow', () => ({
        ImapFlow: class {
          connect = connect;
          logout = vi.fn(async () => {});
          close = vi.fn(() => {});
          removeAllListeners = vi.fn(() => {});
          on = vi.fn(() => this);
        },
      }));

      const { createEmailConnectionManager } = await import(
        '../src/channels/email/connection.js'
      );
      const manager = createEmailConnectionManager(
        BASE_EMAIL_CONFIG,
        'secret',
        async () => {},
      );

      await expect(manager.start()).rejects.toThrow('Authentication failed');
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(childLogger.error).not.toHaveBeenCalled();

      // The failed start left the manager stopped, so start() tries again.
      await expect(manager.start()).rejects.toThrow('Authentication failed');
      expect(connect).toHaveBeenCalledTimes(2);
      await manager.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('setup-time cursor seeding', () => {
  const SEED_CONFIG = {
    address: BASE_EMAIL_CONFIG.address,
    folders: BASE_EMAIL_CONFIG.folders,
    imapHost: BASE_EMAIL_CONFIG.imapHost,
    imapPort: BASE_EMAIL_CONFIG.imapPort,
    imapSecure: BASE_EMAIL_CONFIG.imapSecure,
  };

  function cursorStatePathFor(dataDir: string): string {
    return path.join(
      dataDir,
      'email',
      `${Buffer.from(BASE_EMAIL_CONFIG.address).toString('base64url').replace(/=+$/g, '')}-cursor-state.json`,
    );
  }

  test('seeded cursor makes the poller process mail that arrived before its first poll', async () => {
    const dataDir = makeTempDir('hybridclaw-email-connection-');

    let mailboxUids = [1, 2];
    let uidNext = 3;
    const processedUids: number[] = [];
    const search = vi.fn(async () => [...mailboxUids]);
    const status = vi.fn(async (folder: string) => ({
      path: folder,
      uidNext,
      uidValidity: 1n,
    }));
    const messageFlagsAdd = vi.fn(async () => true);
    const fetch = vi.fn(async function* (uids: number[]) {
      for (const uid of uids) {
        yield {
          uid,
          source: Buffer.from(`raw-${uid}`, 'utf8'),
        };
      }
    });

    vi.doMock('../src/config/config.js', () => ({
      DATA_DIR: dataDir,
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        mailbox = {
          path: 'INBOX',
          uidNext,
          uidValidity: 1n,
        };
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        close = vi.fn(() => {});
        removeAllListeners = vi.fn(() => {});
        on = vi.fn(() => this);
        getMailboxLock = vi.fn(async (folder: string) => {
          this.mailbox = {
            path: folder,
            uidNext,
            uidValidity: 1n,
          };
          return {
            release: vi.fn(),
          };
        });
        status = status;
        search = search;
        fetch = fetch;
        messageFlagsAdd = messageFlagsAdd;
      },
    }));

    const { createEmailConnectionManager, seedEmailFolderCursors } =
      await import('../src/channels/email/connection.js');

    const baselines = await seedEmailFolderCursors(SEED_CONFIG, 'secret');
    expect(baselines).toEqual([
      { folder: 'INBOX', lastProcessedUid: 2, seeded: true },
    ]);

    // Mail lands after setup but before the gateway's poller has ever run —
    // without the seeded cursor, the first poll would baseline past it.
    mailboxUids = [1, 2, 3];
    uidNext = 4;

    const manager = createEmailConnectionManager(
      BASE_EMAIL_CONFIG,
      'secret',
      async (messages) => {
        for (const message of messages) {
          processedUids.push(message.uid);
        }
      },
    );
    await manager.start();
    await manager.stop();

    expect(processedUids).toEqual([3]);
    expect(search).toHaveBeenCalledWith({ uid: '3:*' }, { uid: true });
  });

  test('re-running setup keeps an existing compatible cursor', async () => {
    const dataDir = makeTempDir('hybridclaw-email-connection-');
    const cursorStatePath = cursorStatePathFor(dataDir);
    fs.mkdirSync(path.dirname(cursorStatePath), { recursive: true });
    fs.writeFileSync(
      cursorStatePath,
      JSON.stringify(
        {
          version: 1,
          folders: {
            INBOX: {
              uidValidity: '1',
              lastProcessedUid: 1,
            },
          },
        },
        null,
        2,
      ),
    );

    const status = vi.fn(async (folder: string) => ({
      path: folder,
      uidNext: 5,
      uidValidity: 1n,
    }));

    vi.doMock('../src/config/config.js', () => ({
      DATA_DIR: dataDir,
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        status = status;
      },
    }));

    const { seedEmailFolderCursors } = await import(
      '../src/channels/email/connection.js'
    );

    const baselines = await seedEmailFolderCursors(SEED_CONFIG, 'secret');
    expect(baselines).toEqual([
      { folder: 'INBOX', lastProcessedUid: 1, seeded: false },
    ]);

    const persisted = JSON.parse(fs.readFileSync(cursorStatePath, 'utf8')) as {
      folders: Record<string, { lastProcessedUid: number }>;
    };
    expect(persisted.folders.INBOX.lastProcessedUid).toBe(1);
  });

  test('reseeds from the mailbox head when UIDVALIDITY changed', async () => {
    const dataDir = makeTempDir('hybridclaw-email-connection-');
    const cursorStatePath = cursorStatePathFor(dataDir);
    fs.mkdirSync(path.dirname(cursorStatePath), { recursive: true });
    fs.writeFileSync(
      cursorStatePath,
      JSON.stringify(
        {
          version: 1,
          folders: {
            INBOX: {
              uidValidity: '1',
              lastProcessedUid: 7,
            },
          },
        },
        null,
        2,
      ),
    );

    const status = vi.fn(async (folder: string) => ({
      path: folder,
      uidNext: 5,
      uidValidity: 2n,
    }));

    vi.doMock('../src/config/config.js', () => ({
      DATA_DIR: dataDir,
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        status = status;
      },
    }));

    const { seedEmailFolderCursors } = await import(
      '../src/channels/email/connection.js'
    );

    const baselines = await seedEmailFolderCursors(SEED_CONFIG, 'secret');
    expect(baselines).toEqual([
      { folder: 'INBOX', lastProcessedUid: 4, seeded: true },
    ]);

    const persisted = JSON.parse(fs.readFileSync(cursorStatePath, 'utf8')) as {
      folders: Record<
        string,
        { uidValidity: string; lastProcessedUid: number }
      >;
    };
    expect(persisted.folders.INBOX).toEqual({
      uidValidity: '2',
      lastProcessedUid: 4,
    });
  });
});
