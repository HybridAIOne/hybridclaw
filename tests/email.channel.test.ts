import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  isEmailAddress,
  matchesEmailAllowList,
  normalizeEmailAddress,
} from '../src/channels/email/allowlist.js';
import {
  createOutboundThreadContext,
  createThreadTracker,
  ensureReplySubject,
} from '../src/channels/email/threading.js';
import { useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hybridclaw-email-');

const BASE_EMAIL_CONFIG = {
  enabled: true,
  imapHost: 'imap.example.com',
  imapPort: 993,
  imapSecure: true,
  smtpHost: 'smtp.example.com',
  smtpPort: 587,
  smtpSecure: false,
  address: 'agent@example.com',
  password: 'email-app-password',
  pollIntervalMs: 30000,
  folders: ['INBOX'],
  allowFrom: ['boss@example.com'],
  textChunkLimit: 50000,
  mediaMaxMb: 20,
  accounts: [],
};

const inboundDataDirs: string[] = [];

async function importEmailInboundModule() {
  vi.resetModules();
  const dataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'hybridclaw-email-inbound-'),
  );
  inboundDataDirs.push(dataDir);
  vi.doMock('../src/config/config.js', () => ({
    get CONTAINER_SANDBOX_MODE() {
      return 'host';
    },
    get DATA_DIR() {
      return dataDir;
    },
  }));
  return await import('../src/channels/email/inbound.js');
}

function buildMultipartEmail(params: {
  from: string;
  inReplyTo?: string;
  messageId: string;
  subject: string;
  text: string;
}): string {
  return [
    `From: ${params.from}`,
    'To: Agent <agent@example.com>',
    `Subject: ${params.subject}`,
    `Message-ID: ${params.messageId}`,
    ...(params.inReplyTo ? [`In-Reply-To: ${params.inReplyTo}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="EMAIL-BOUNDARY"',
    '',
    '--EMAIL-BOUNDARY',
    'Content-Type: text/plain; charset="utf-8"',
    '',
    params.text,
    '--EMAIL-BOUNDARY',
    'Content-Type: text/plain; name="plan.txt"',
    'Content-Disposition: attachment; filename="plan.txt"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('quarterly plan').toString('base64'),
    '--EMAIL-BOUNDARY--',
    '',
  ].join('\r\n');
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('../src/config/config.js');
  vi.resetModules();
  while (inboundDataDirs.length > 0) {
    const dataDir = inboundDataDirs.pop();
    if (!dataDir) continue;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

describe('email allowlist helpers', () => {
  test('normalizes and validates email addresses', () => {
    expect(normalizeEmailAddress('Boss <BOSS@example.com>')).toBe(
      'boss@example.com',
    );
    expect(isEmailAddress('ops@example.com')).toBe(true);
    expect(normalizeEmailAddress('not-an-email')).toBeNull();
  });

  test('matches exact, wildcard-domain, and global allowlist entries', () => {
    expect(
      matchesEmailAllowList(['boss@example.com'], 'boss@example.com'),
    ).toBe(true);
    expect(matchesEmailAllowList(['*@example.com'], 'boss@example.com')).toBe(
      true,
    );
    expect(matchesEmailAllowList(['*'], 'boss@other.com')).toBe(true);
    expect(matchesEmailAllowList([], 'boss@example.com')).toBe(false);
  });
});

describe('email threading helpers', () => {
  test('tracks the latest thread context per sender', () => {
    const tracker = createThreadTracker();
    tracker.remember('boss@example.com', {
      subject: 'Quarterly plan',
      messageId: '<msg-1@example.com>',
      references: ['<ref-1@example.com>'],
    });

    const next = createOutboundThreadContext(
      tracker.get('boss@example.com'),
      '<msg-2@example.com>',
      ensureReplySubject('Quarterly plan'),
    );
    expect(next).toEqual({
      subject: 'Re: Quarterly plan',
      messageId: '<msg-2@example.com>',
      references: ['<ref-1@example.com>', '<msg-1@example.com>'],
    });
  });
});

describe('email inbound parsing', () => {
  test('ignores self-messages and blocked senders', async () => {
    const { processInboundEmail } = await importEmailInboundModule();
    const raw = [
      'From: Agent <agent@example.com>',
      'To: Agent <agent@example.com>',
      'Subject: Hello',
      'Message-ID: <self@example.com>',
      '',
      'self message',
      '',
    ].join('\r\n');

    await expect(
      processInboundEmail(raw, BASE_EMAIL_CONFIG, 'agent@example.com'),
    ).resolves.toBeNull();

    const blocked = await processInboundEmail(
      raw.replace('Agent <agent@example.com>', 'Other <other@example.com>'),
      BASE_EMAIL_CONFIG,
      'agent@example.com',
    );
    expect(blocked).toBeNull();
  });

  test('parses subject context, threading headers, and attachments', async () => {
    const { cleanupEmailInboundMedia, processInboundEmail } =
      await importEmailInboundModule();
    const result = await processInboundEmail(
      buildMultipartEmail({
        from: 'Boss <boss@example.com>',
        messageId: '<msg-1@example.com>',
        subject: 'Quarterly plan',
        text: 'Please review the attachment.',
      }),
      BASE_EMAIL_CONFIG,
      'agent@example.com',
    );

    expect(result).not.toBeNull();
    expect(result?.sessionId).toBe(
      'agent:main:channel:email:chat:dm:peer:boss%40example.com',
    );
    expect(result?.content).toContain('[Subject: Quarterly plan]');
    expect(result?.content).toContain('Please review the attachment.');
    expect(result?.media).toHaveLength(1);
    expect(result?.threadContext).toEqual({
      subject: 'Quarterly plan',
      messageId: '<msg-1@example.com>',
      references: [],
    });
    expect(result?.media[0]?.filename).toBe('plan.txt');
    expect(fs.existsSync(result?.media[0]?.path || '')).toBe(true);
    expect(result?.media[0]?.path || '').toContain('uploaded-media-cache');

    if (result) {
      await cleanupEmailInboundMedia(result.media);
      expect(fs.existsSync(result.media[0]?.path || '')).toBe(true);
    }
  });

  test('builds inbound session key for the supplied agent', async () => {
    const { cleanupEmailInboundMedia, processInboundEmail } =
      await importEmailInboundModule();
    const result = await processInboundEmail(
      buildMultipartEmail({
        from: 'Boss <boss@example.com>',
        messageId: '<msg-agent@example.com>',
        subject: 'Pipeline',
        text: 'Please review.',
      }),
      BASE_EMAIL_CONFIG,
      'sales@example.com',
      'sales',
    );

    expect(result?.agentId).toBe('sales');
    expect(result?.sessionId).toBe(
      'agent:sales:channel:email:chat:dm:peer:boss%40example.com',
    );

    if (result) {
      await cleanupEmailInboundMedia(result.media);
    }
  });

  test('omits the subject prefix for reply threads', async () => {
    const { cleanupEmailInboundMedia, processInboundEmail } =
      await importEmailInboundModule();
    const result = await processInboundEmail(
      buildMultipartEmail({
        from: 'Boss <boss@example.com>',
        inReplyTo: '<msg-0@example.com>',
        messageId: '<msg-1@example.com>',
        subject: 'Re: Quarterly plan',
        text: 'Thanks for the update.',
      }),
      BASE_EMAIL_CONFIG,
      'agent@example.com',
    );

    expect(result?.content.startsWith('[Subject:')).toBe(false);
    expect(result?.threadContext?.references).toEqual(['<msg-0@example.com>']);

    if (result) {
      await cleanupEmailInboundMedia(result.media);
    }
  });
});

describe('email delivery helpers', () => {
  test('renders multipart html from lightweight email formatting', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-html@example.com>',
      })),
    };

    await sendEmail({
      transport,
      to: 'boss@example.com',
      body: [
        'Executive summary:',
        '',
        '- *HybridAI GmbH* registration updated',
        '- `message` reads now route correctly',
        '',
        '-- ',
        '',
        '*Hybot*',
        'Personal Assistant',
      ].join('\n'),
      selfAddress: 'agent@example.com',
      threadContext: null,
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        text: [
          'Executive summary:',
          '',
          '- *HybridAI GmbH* registration updated',
          '- `message` reads now route correctly',
          '',
          '-- ',
          '',
          '*Hybot*',
          'Personal Assistant',
        ].join('\n'),
        html: expect.stringContaining('<strong>HybridAI GmbH</strong>'),
      }),
    );
    const html = String(transport.sendMail.mock.calls[0]?.[0]?.html || '');
    expect(html).toContain('<ul>');
    expect(html).toContain('<code>message</code>');
    expect(html).toMatch(/<hr\s*\/?>/);
    expect(html).toContain('<strong>Hybot</strong>');
  });

  test('sanitizes raw html from outbound email bodies', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-sanitized@example.com>',
      })),
    };

    await sendEmail({
      transport,
      to: 'boss@example.com',
      body: [
        'Executive summary',
        '',
        '<script>alert("xss")</script>',
        '<img src=x onerror=alert(1)>',
        '',
        '- *Safe item*',
      ].join('\n'),
      selfAddress: 'agent@example.com',
      threadContext: null,
    });

    const html = String(transport.sendMail.mock.calls[0]?.[0]?.html || '');
    expect(html).toContain('<p>Executive summary</p>');
    expect(html).toContain('<strong>Safe item</strong>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('onerror=');
  });

  test('logs outbound email delivery metadata without body content', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const loggerInfo = vi.fn();
    const loggerWarn = vi.fn();
    vi.doMock('../src/logger.js', () => ({
      logger: {
        info: loggerInfo,
        warn: loggerWarn,
      },
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-logged@example.com>',
        accepted: ['boss@example.com'],
        rejected: [],
        pending: [],
        response: '250 2.0.0 queued as ABC123',
      })),
    };

    await sendEmail({
      transport,
      to: 'boss@example.com',
      body: 'Sensitive body should not appear in logs.',
      selfAddress: 'agent@example.com',
      threadContext: null,
    });

    expect(loggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'email',
        to: 'boss@example.com',
        subject: 'HybridClaw',
        messageId: '<sent-logged@example.com>',
        chunkIndex: 1,
        chunkCount: 1,
        hasAttachment: false,
        response: '250 2.0.0 queued as ABC123',
      }),
      'Email send completed',
    );
    expect(loggerInfo.mock.calls[0]?.[0]).not.toHaveProperty('body');
    expect(loggerInfo.mock.calls[0]?.[0]).not.toHaveProperty('text');
    expect(loggerWarn).not.toHaveBeenCalled();
  });

  test('warns when SMTP reports rejected or pending recipients', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const loggerInfo = vi.fn();
    const loggerWarn = vi.fn();
    vi.doMock('../src/logger.js', () => ({
      logger: {
        info: loggerInfo,
        warn: loggerWarn,
      },
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-warning@example.com>',
        accepted: ['boss@example.com'],
        rejected: ['blocked@example.com'],
        pending: ['slow@example.com'],
        response: '250 queued with warnings',
      })),
    };

    await sendEmail({
      transport,
      to: 'boss@example.com',
      body: 'Sensitive body should not appear in logs.',
      selfAddress: 'agent@example.com',
      threadContext: null,
    });

    expect(loggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'email',
        to: 'boss@example.com',
        subject: 'HybridClaw',
        messageId: '<sent-warning@example.com>',
        response: '250 queued with warnings',
      }),
      'Email send completed',
    );
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'email',
        to: 'boss@example.com',
        subject: 'HybridClaw',
        messageId: '<sent-warning@example.com>',
        accepted: ['boss@example.com'],
        acceptedCount: 1,
        rejected: ['blocked@example.com'],
        rejectedCount: 1,
        pending: ['slow@example.com'],
        pendingCount: 1,
        response: '250 queued with warnings',
      }),
      'Email send reported recipient delivery issues',
    );
  });

  test('builds outbound email delivery metadata from token usage', async () => {
    const { buildEmailDeliveryMetadata } = await import(
      '../src/channels/email/metadata.js'
    );

    expect(
      buildEmailDeliveryMetadata({
        agentId: 'main',
        model: 'hybridai/gpt-5',
        provider: 'hybridai',
        tokenUsage: {
          modelCalls: 1,
          apiUsageAvailable: false,
          apiPromptTokens: 0,
          apiCompletionTokens: 0,
          apiTotalTokens: 0,
          apiCacheUsageAvailable: false,
          apiCacheReadTokens: 0,
          apiCacheWriteTokens: 0,
          estimatedPromptTokens: 400,
          estimatedCompletionTokens: 834,
          estimatedTotalTokens: 1234,
        },
      }),
    ).toEqual({
      agentId: 'main',
      model: 'hybridai/gpt-5',
      provider: 'hybridai',
      totalTokens: 1234,
      tokenSource: 'estimated',
      cacheReadTokens: null,
      cacheWriteTokens: null,
    });
  });

  test('includes prompt cache tokens in delivery metadata when reported', async () => {
    const { buildEmailDeliveryMetadata, buildEmailMetadataHeaders } =
      await import('../src/channels/email/metadata.js');
    expect(
      buildEmailDeliveryMetadata({
        agentId: 'main',
        model: 'anthropic/claude-sonnet-5',
        provider: 'anthropic',
        tokenUsage: {
          modelCalls: 1,
          apiUsageAvailable: true,
          apiPromptTokens: 400,
          apiCompletionTokens: 100,
          apiTotalTokens: 500,
          apiCacheUsageAvailable: true,
          apiCacheReadTokens: 350,
          apiCacheWriteTokens: 50,
          estimatedPromptTokens: 0,
          estimatedCompletionTokens: 0,
          estimatedTotalTokens: 0,
        },
      }),
    ).toEqual({
      agentId: 'main',
      model: 'anthropic/claude-sonnet-5',
      provider: 'anthropic',
      totalTokens: 500,
      tokenSource: 'api',
      cacheReadTokens: 350,
      cacheWriteTokens: 50,
    });
    expect(
      buildEmailMetadataHeaders({
        agentId: 'main',
        model: 'anthropic/claude-sonnet-5',
        provider: 'anthropic',
        totalTokens: 500,
        tokenSource: 'api',
        cacheReadTokens: 350,
        cacheWriteTokens: 50,
      }),
    ).toEqual({
      'X-HybridClaw-Agent-Id': 'main',
      'X-HybridClaw-LLM': 'anthropic/claude-sonnet-5',
      'X-HybridClaw-Provider': 'anthropic',
      'X-HybridClaw-Total-Tokens': '500',
      'X-HybridClaw-Token-Source': 'api',
      'X-HybridClaw-Cache-Read-Tokens': '350',
      'X-HybridClaw-Cache-Write-Tokens': '50',
    });
  });

  test('adds HybridClaw metadata headers to outbound email sends', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-metadata@example.com>',
      })),
    };

    await sendEmail({
      transport,
      to: 'boss@example.com',
      body: 'Here is the update.',
      selfAddress: 'agent@example.com',
      threadContext: null,
      metadata: {
        agentId: 'main',
        model: 'hybridai/gpt-5',
        provider: 'hybridai',
        totalTokens: 1234,
        tokenSource: 'api',
        cacheReadTokens: null,
        cacheWriteTokens: null,
      },
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: {
          'X-HybridClaw-Agent-Id': 'main',
          'X-HybridClaw-LLM': 'hybridai/gpt-5',
          'X-HybridClaw-Provider': 'hybridai',
          'X-HybridClaw-Total-Tokens': '1234',
          'X-HybridClaw-Token-Source': 'api',
        },
      }),
    );
  });

  test('adds reply subject and threading headers on outbound send', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-1@example.com>',
      })),
    };

    const result = await sendEmail({
      transport,
      to: 'boss@example.com',
      body: 'Here is the update.',
      selfAddress: 'agent@example.com',
      threadContext: {
        subject: 'Quarterly plan',
        messageId: '<msg-1@example.com>',
        references: ['<ref-1@example.com>'],
      },
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'agent@example.com',
        to: 'boss@example.com',
        subject: 'Re: Quarterly plan',
        inReplyTo: '<msg-1@example.com>',
        references: '<ref-1@example.com> <msg-1@example.com>',
        text: 'Here is the update.',
        html: expect.stringContaining('<p>Here is the update.</p>'),
      }),
    );
    expect(result.threadContext).toEqual({
      subject: 'Re: Quarterly plan',
      messageId: '<sent-1@example.com>',
      references: ['<ref-1@example.com>', '<msg-1@example.com>'],
    });
  });

  test('forwards explicit threading headers on outbound send', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-explicit@example.com>',
      })),
    };

    const result = await sendEmail({
      transport,
      to: 'boss@example.com',
      body: '[Subject: Quarterly plan]\n\nHere is the update.',
      selfAddress: 'agent@example.com',
      threadContext: {
        subject: 'Other thread',
        messageId: '<other@example.com>',
        references: ['<older@example.com>'],
      },
      inReplyTo: '<msg-1@example.com>',
      references: ['<ref-1@example.com>', '<msg-1@example.com>'],
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'agent@example.com',
        to: 'boss@example.com',
        subject: 'Quarterly plan',
        inReplyTo: '<msg-1@example.com>',
        references: '<ref-1@example.com> <msg-1@example.com>',
        text: 'Here is the update.',
        html: expect.stringContaining('<p>Here is the update.</p>'),
      }),
    );
    expect(result.threadContext).toEqual({
      subject: 'Quarterly plan',
      messageId: '<sent-explicit@example.com>',
      references: ['<ref-1@example.com>', '<msg-1@example.com>'],
    });
  });

  test('normalizes explicit threading headers to the latest referenced parent', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-normalized@example.com>',
      })),
    };

    const result = await sendEmail({
      transport,
      to: 'boss@example.com',
      body: 'Here is the update.',
      subject: 'Quarterly plan',
      selfAddress: 'agent@example.com',
      threadContext: null,
      inReplyTo: '<root@example.com>',
      references: ['<root@example.com>', '<latest@example.com>'],
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'agent@example.com',
        to: 'boss@example.com',
        subject: 'Quarterly plan',
        inReplyTo: '<latest@example.com>',
        references: '<root@example.com> <latest@example.com>',
        text: 'Here is the update.',
      }),
    );
    expect(result.threadContext).toEqual({
      subject: 'Quarterly plan',
      messageId: '<sent-normalized@example.com>',
      references: ['<root@example.com>', '<latest@example.com>'],
    });
  });

  test('defaults explicit references from inReplyTo when omitted', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-explicit-parent@example.com>',
      })),
    };

    const result = await sendEmail({
      transport,
      to: 'boss@example.com',
      body: 'Here is the update.',
      subject: 'Quarterly plan',
      selfAddress: 'agent@example.com',
      threadContext: null,
      inReplyTo: '<msg-1@example.com>',
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'agent@example.com',
        to: 'boss@example.com',
        subject: 'Quarterly plan',
        inReplyTo: '<msg-1@example.com>',
        references: '<msg-1@example.com>',
        text: 'Here is the update.',
      }),
    );
    expect(result.threadContext).toEqual({
      subject: 'Quarterly plan',
      messageId: '<sent-explicit-parent@example.com>',
      references: ['<msg-1@example.com>'],
    });
  });

  // Regression: a caller (an agent calling the message-send tool) can supply
  // any string as the parent. Lifting the run id out of the inbound Subject
  // and passing it as the parent produced `In-Reply-To: <b5f8b8885a84>` on the
  // wire — syntactically not a msg-id (RFC 5322 requires `id-left@id-right`),
  // so it matches nothing in any client, and the reply orphans out of its
  // thread. The known thread context must win over an unusable parent.
  test('ignores a caller-supplied parent that is not a Message-ID', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-orphan@example.com>',
      })),
    };

    await sendEmail({
      transport,
      to: 'boss@example.com',
      body: 'Received, thanks.',
      selfAddress: 'agent@example.com',
      threadContext: {
        subject: 'weekly status b5f8b8885a84',
        messageId: '<178634181362.1410672.119560@example.com>',
        references: [],
      },
      inReplyTo: 'b5f8b8885a84',
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'Re: weekly status b5f8b8885a84',
        inReplyTo: '<178634181362.1410672.119560@example.com>',
        references: '<178634181362.1410672.119560@example.com>',
      }),
    );
  });

  test('drops an unusable parent when no thread context is known', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-no-thread@example.com>',
      })),
    };

    await sendEmail({
      transport,
      to: 'boss@example.com',
      body: 'Received, thanks.',
      subject: 'Status',
      selfAddress: 'agent@example.com',
      threadContext: null,
      inReplyTo: 'b5f8b8885a84',
    });

    expect(transport.sendMail.mock.calls[0]?.[0]?.inReplyTo).toBeUndefined();
    expect(transport.sendMail.mock.calls[0]?.[0]?.references).toBeUndefined();
    expect(transport.sendMail.mock.calls[0]?.[0]?.subject).toBe('Status');
  });

  test('extracts inline subject prefixes and attaches files', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const tempDir = makeTempDir();
    const filePath = path.join(tempDir, 'report.txt');
    fs.writeFileSync(filePath, 'report');

    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-2@example.com>',
      })),
    };

    await sendEmail({
      transport,
      to: 'ops@example.com',
      body: '[Subject: Deployment complete]\n\nAttached is the report.',
      selfAddress: 'agent@example.com',
      threadContext: null,
      attachments: [{ path: filePath, filename: '', mimeType: 'text/plain' }],
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'Deployment complete',
        text: 'Attached is the report.',
        html: expect.stringContaining('<p>Attached is the report.</p>'),
        attachments: [
          expect.objectContaining({
            path: filePath,
            filename: 'report.txt',
          }),
        ],
      }),
    );
  });

  test('prefers explicit subject and forwards cc and bcc recipients', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');

    const transport = {
      sendMail: vi.fn(async (_mail: unknown) => ({
        messageId: '<sent-3@example.com>',
      })),
    };

    await sendEmail({
      transport,
      to: 'ops@example.com',
      body: '[Subject: Deployment complete]\n\nAttached is the report.',
      subject: 'Quarterly update',
      cc: ['finance@example.com'],
      bcc: ['audit@example.com'],
      selfAddress: 'agent@example.com',
      threadContext: {
        subject: 'Previous conversation',
        messageId: '<previous@example.com>',
        references: [],
      },
    });

    expect(transport.sendMail.mock.calls[0]?.[0]).not.toHaveProperty(
      'inReplyTo',
    );
    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ops@example.com',
        subject: 'Quarterly update',
        cc: ['finance@example.com'],
        bcc: ['audit@example.com'],
        text: 'Attached is the report.',
        html: expect.stringContaining('<p>Attached is the report.</p>'),
      }),
    );
  });

  test('sends attachment-only email without inserting placeholder body text', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 50000,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const tempDir = makeTempDir();
    const filePath = path.join(tempDir, 'report.txt');
    fs.writeFileSync(filePath, 'report');

    const transport = {
      sendMail: vi.fn(async () => ({
        messageId: '<sent-attachment-only@example.com>',
      })),
    };

    await sendEmail({
      transport,
      to: 'ops@example.com',
      body: '',
      selfAddress: 'agent@example.com',
      threadContext: null,
      attachments: [{ path: filePath, filename: '', mimeType: 'text/plain' }],
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        text: undefined,
        html: undefined,
        attachments: [
          expect.objectContaining({
            path: filePath,
            filename: 'report.txt',
          }),
        ],
      }),
    );
  });

  test('sends multiple files once, on the first part of a long reply', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      EMAIL_TEXT_CHUNK_LIMIT: 500,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const dir = makeTempDir();
    const attachments = ['a.json', 'b.json'].map((filename) => {
      const file = path.join(dir, filename);
      fs.writeFileSync(file, '{}');
      return { path: file, filename, mimeType: 'application/json' };
    });
    const sendMail = vi
      .fn()
      .mockResolvedValue({ messageId: '<part@example.com>' });
    await sendEmail({
      transport: { sendMail },
      to: 'sales@example.com',
      selfAddress: 'agent@example.com',
      threadContext: null,
      body: 'x'.repeat(800),
      attachments,
    });
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail.mock.calls[0][0]).toMatchObject({
      attachments: [{ filename: 'a.json' }, { filename: 'b.json' }],
    });
    expect(sendMail.mock.calls[1][0]).toHaveProperty('attachments', undefined);
  });

  test('does not send a partial review or expose a missing file path', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      EMAIL_TEXT_CHUNK_LIMIT: 500,
    }));
    const { sendEmail } = await import('../src/channels/email/delivery.js');
    const sendMail = vi.fn();
    const dir = makeTempDir();
    await expect(
      sendEmail({
        transport: { sendMail },
        to: 'sales@example.com',
        selfAddress: 'agent@example.com',
        threadContext: null,
        body: 'See attached.',
        attachments: [
          {
            path: path.join(dir, 'missing.json'),
            filename: 'missing.json',
            mimeType: 'application/json',
          },
        ],
      }),
    ).rejects.toThrow(expect.not.stringContaining(dir));
    expect(sendMail).not.toHaveBeenCalled();
  });

  test('chunks long email bodies according to the configured limit', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_TEXT_CHUNK_LIMIT: 500,
    }));
    const { prepareEmailTextChunks } = await import(
      '../src/channels/email/delivery.js'
    );

    expect(prepareEmailTextChunks('x'.repeat(1200))).toHaveLength(3);
  });
});

describe('email runtime', () => {
  test('appends outbound email copies to the IMAP sent folder', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_PASSWORD: 'email-app-password',
      EMAIL_TEXT_CHUNK_LIMIT: 50_000,
      getConfigSnapshot: () => ({
        email: BASE_EMAIL_CONFIG,
      }),
    }));

    const sendMail = vi.fn(async () => ({
      messageId: '<sent-runtime@example.com>',
    }));
    const createTransport = vi.fn(() => ({
      close: vi.fn(async () => {}),
      verify: vi.fn(async () => {}),
      sendMail,
    }));
    const append = vi.fn(async () => ({
      destination: 'Sent',
      uid: 99,
    }));
    const list = vi.fn(async () => [
      {
        path: 'INBOX',
        name: 'Inbox',
        flags: new Set<string>(),
        specialUse: '\\Inbox',
      },
      {
        path: 'Sent',
        name: 'Sent',
        flags: new Set<string>(),
        specialUse: '\\Sent',
      },
    ]);
    const search = vi.fn(async () => []);

    vi.doMock('nodemailer', () => ({
      default: {
        createTransport,
      },
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        mailbox = { path: 'Sent' };
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        close = vi.fn(() => {});
        list = list;
        getMailboxLock = vi.fn(async (path: string) => ({
          path,
          release: vi.fn(),
        }));
        search = search;
        append = append;
      },
    }));
    vi.doMock('../src/channels/email/connection.ts', () => ({
      createEmailConnectionManager: vi.fn(() => ({
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
      })),
    }));
    vi.doMock('../src/channels/email/inbound.ts', () => ({
      cleanupEmailInboundMedia: vi.fn(async () => {}),
      processInboundEmail: vi.fn(async () => null),
    }));

    const { createEmailRuntime } = await import(
      '../src/channels/email/runtime.js'
    );
    const runtime = createEmailRuntime();

    const changedSender = {
      agentId: 'research',
      expectedFrom: 'other@example.com',
    };
    await expect(
      runtime.sendToEmail('boss@example.com', 'Hello', changedSender),
    ).rejects.toThrow();
    await expect(
      runtime.sendEmailAttachmentTo({
        ...changedSender,
        to: 'boss@example.com',
        filePath: 'report.pdf',
      }),
    ).rejects.toThrow();
    expect(createTransport).not.toHaveBeenCalled();

    // An agent without its own mailbox is told which address it used.
    const from = await runtime.sendToEmail(
      'boss@example.com',
      'hello from the bot',
      {
        agentId: 'research',
        fromName: 'assist',
        expectedFrom: 'agent@example.com',
      },
    );

    expect(from).toBe('agent@example.com');
    // The prompt names the same fallback mailbox the runtime sent from.
    const { resolveAgentSenderEmailAddress } = await import(
      '../src/channels/email/agent-account.js'
    );
    const { getRuntimeConfig } = await import(
      '../src/config/runtime-config.js'
    );
    expect(
      resolveAgentSenderEmailAddress(
        { email: BASE_EMAIL_CONFIG, agents: getRuntimeConfig().agents },
        'research',
      ),
    ).toEqual({ address: from, own: false });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]?.[0]?.from).toEqual({
      name: 'assist',
      address: 'agent@example.com',
    });
    const generatedMessageId = String(
      sendMail.mock.calls[0]?.[0]?.messageId || '',
    );
    expect(generatedMessageId).toMatch(/^<.+@example\.com>$/);
    expect(search).toHaveBeenCalledWith(
      { header: { 'message-id': generatedMessageId } },
      { uid: true },
    );
    expect(append).toHaveBeenCalledWith(
      'Sent',
      expect.any(Buffer),
      ['\\Seen'],
      expect.any(Date),
    );
  });

  // End-to-end shape of the bug: the agent answers an inbound mail by
  // addressing the sender and supplying its own parent id, taken from the
  // inbound Subject rather than from the Message-ID. The runtime already
  // remembered the real thread for that sender, so the reply must still land
  // in it instead of starting an untitled one.
  test('keeps a reply in its thread when the agent supplies an unusable parent', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_PASSWORD: 'email-app-password',
      EMAIL_TEXT_CHUNK_LIMIT: 50_000,
      getConfigSnapshot: () => ({
        email: BASE_EMAIL_CONFIG,
      }),
    }));

    const sendMail = vi.fn(async () => ({
      messageId: '<sent-reply@example.com>',
    }));
    const createTransport = vi.fn(() => ({
      close: vi.fn(async () => {}),
      verify: vi.fn(async () => {}),
      sendMail,
    }));
    const callbacks = new Map<
      string,
      (
        messages: Array<{ folder: string; raw: Buffer; uid: number }>,
      ) => Promise<void>
    >();

    vi.doMock('nodemailer', () => ({ default: { createTransport } }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        mailbox = { path: 'Sent' };
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        close = vi.fn(() => {});
        list = vi.fn(async () => [
          { path: 'Sent', name: 'Sent', flags: new Set<string>() },
        ]);
        getMailboxLock = vi.fn(async (folder: string) => ({
          path: folder,
          release: vi.fn(),
        }));
        search = vi.fn(async () => []);
        append = vi.fn(async () => ({ destination: 'Sent', uid: 7 }));
      },
    }));
    vi.doMock('../src/channels/email/connection.ts', () => ({
      createEmailConnectionManager: vi.fn(
        (
          config: { address: string },
          _password: string,
          callback: (
            messages: Array<{ folder: string; raw: Buffer; uid: number }>,
          ) => Promise<void>,
        ) => {
          callbacks.set(config.address, callback);
          return { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
        },
      ),
    }));
    vi.doMock('../src/channels/email/inbound.ts', () => ({
      cleanupEmailInboundMedia: vi.fn(async () => {}),
      processInboundEmail: vi.fn(async () => ({
        sessionId: 'agent:main:channel:email:chat:dm:peer:boss%40example.com',
        agentId: 'main',
        guildId: null,
        channelId: 'boss@example.com',
        userId: 'boss@example.com',
        username: 'Boss',
        content: 'Please reply in-thread with a short confirmation.',
        media: [],
        senderAddress: 'boss@example.com',
        senderName: 'Boss',
        subject: 'weekly status b5f8b8885a84',
        threadContext: {
          subject: 'weekly status b5f8b8885a84',
          messageId: '<178634181362.1410672.119560@example.com>',
          references: [],
        },
      })),
    }));

    const { createEmailRuntime } = await import(
      '../src/channels/email/runtime.js'
    );
    const runtime = createEmailRuntime();

    await runtime.initEmail(async (...args) => {
      // The agent addresses the sender itself and hands over a "parent" it
      // lifted out of the subject line instead of the real Message-ID.
      await runtime.sendToEmail('boss@example.com', 'Received, thanks.', {
        inReplyTo: 'b5f8b8885a84',
      });
      void args;
    });
    await callbacks.get('agent@example.com')?.([
      { folder: 'INBOX', raw: Buffer.from('raw'), uid: 1 },
    ]);

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'boss@example.com',
        subject: 'Re: weekly status b5f8b8885a84',
        inReplyTo: '<178634181362.1410672.119560@example.com>',
      }),
    );
  });

  test('routes inbound account messages to mapped agents and replies from that account', async () => {
    const accounts = [
      {
        ...BASE_EMAIL_CONFIG,
        agentId: 'sales',
        address: 'sales@example.com',
        password: 'sales-password',
        allowFrom: ['lead@example.com'],
      },
      {
        ...BASE_EMAIL_CONFIG,
        agentId: 'support',
        address: 'support@example.com',
        password: 'support-password',
        allowFrom: ['customer@example.com'],
      },
    ];

    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_PASSWORD: '',
      EMAIL_TEXT_CHUNK_LIMIT: 50_000,
      getConfigSnapshot: () => ({
        email: {
          ...BASE_EMAIL_CONFIG,
          address: '',
          password: '',
          accounts,
        },
      }),
    }));

    const transports: Array<{
      options: unknown;
      sendMail: ReturnType<typeof vi.fn>;
    }> = [];
    const createTransport = vi.fn((options: unknown) => {
      const transport = {
        options,
        close: vi.fn(async () => {}),
        verify: vi.fn(async () => {}),
        sendMail: vi.fn(async () => ({
          accepted: ['customer@example.com'],
          rejected: [],
          pending: [],
          messageId: '<reply@example.com>',
        })),
      };
      transports.push(transport);
      return transport;
    });
    const append = vi.fn(async () => ({
      destination: 'Sent',
      uid: 101,
    }));
    const list = vi.fn(async () => [
      { path: 'Sent', name: 'Sent', flags: new Set<string>() },
    ]);
    const search = vi.fn(async () => []);
    const callbacks = new Map<
      string,
      (
        messages: Array<{ folder: string; raw: Buffer; uid: number }>,
      ) => Promise<void>
    >();
    const processInboundEmail = vi.fn(
      async (
        _raw: Buffer,
        _config: unknown,
        _selfAddress: string,
        agentId: string,
      ) => ({
        sessionId: `agent:${agentId}:channel:email:chat:dm:peer:customer%40example.com`,
        agentId,
        guildId: null,
        channelId: 'customer@example.com',
        userId: 'customer@example.com',
        username: 'Customer',
        content: 'Need help',
        media: [],
        senderAddress: 'customer@example.com',
        senderName: 'Customer',
        subject: 'Support',
        threadContext: null,
      }),
    );

    vi.doMock('nodemailer', () => ({
      default: {
        createTransport,
      },
    }));
    vi.doMock('imapflow', () => ({
      ImapFlow: class {
        mailbox = { path: 'Sent' };
        connect = vi.fn(async () => {});
        logout = vi.fn(async () => {});
        close = vi.fn(() => {});
        list = list;
        getMailboxLock = vi.fn(async (folder: string) => ({
          path: folder,
          release: vi.fn(),
        }));
        search = search;
        append = append;
      },
    }));
    vi.doMock('../src/channels/email/connection.ts', () => ({
      createEmailConnectionManager: vi.fn(
        (
          config: { address: string },
          _password: string,
          callback: (
            messages: Array<{ folder: string; raw: Buffer; uid: number }>,
          ) => Promise<void>,
        ) => {
          callbacks.set(config.address, callback);
          return {
            start: vi.fn(async () => {}),
            stop: vi.fn(async () => {}),
          };
        },
      ),
    }));
    vi.doMock('../src/channels/email/inbound.ts', () => ({
      cleanupEmailInboundMedia: vi.fn(async () => {}),
      processInboundEmail,
    }));

    const { createEmailRuntime } = await import(
      '../src/channels/email/runtime.js'
    );
    const runtime = createEmailRuntime();
    const handled = vi.fn(async (...args) => {
      const reply = args[7];
      const context = args[8];
      expect(context.accountAddress).toBe('support@example.com');
      expect(context.agentId).toBe('support');
      await reply('Support reply');
    });

    await runtime.initEmail(handled);
    await callbacks.get('support@example.com')?.([
      {
        folder: 'INBOX',
        raw: Buffer.from('raw'),
        uid: 1,
      },
    ]);

    expect(processInboundEmail).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.objectContaining({
        address: 'support@example.com',
        agentId: 'support',
      }),
      'support@example.com',
      'support',
    );
    expect(handled).toHaveBeenCalledWith(
      'agent:support:channel:email:chat:dm:peer:customer%40example.com',
      null,
      'customer@example.com',
      'customer@example.com',
      'Customer',
      'Need help',
      [],
      expect.any(Function),
      expect.objectContaining({
        accountAddress: 'support@example.com',
        agentId: 'support',
      }),
    );
    expect(transports).toHaveLength(2);
    const supportTransport = transports.find(
      (transport) =>
        (transport.options as { auth?: { user?: string } }).auth?.user ===
        'support@example.com',
    );
    expect(supportTransport?.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'support@example.com',
        to: 'customer@example.com',
        text: 'Support reply',
      }),
    );
  });

  test('polls the top-level mailbox as the default agent alongside additional agent mailboxes', async () => {
    const accounts = [
      {
        ...BASE_EMAIL_CONFIG,
        agentId: 'support',
        address: 'support@example.com',
        password: 'support-password',
      },
    ];

    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_PASSWORD: '',
      EMAIL_TEXT_CHUNK_LIMIT: 50_000,
      getConfigSnapshot: () => ({
        email: {
          ...BASE_EMAIL_CONFIG,
          address: 'main@example.com',
          password: 'main-password',
          accounts,
        },
      }),
    }));

    const transports: Array<{ authUser?: string }> = [];
    const createTransport = vi.fn((options: { auth?: { user?: string } }) => {
      transports.push({ authUser: options.auth?.user });
      return {
        close: vi.fn(async () => {}),
        verify: vi.fn(async () => {}),
      };
    });
    const connections: Array<{
      address: string;
      agentId: string;
      password: string;
    }> = [];

    vi.doMock('nodemailer', () => ({
      default: {
        createTransport,
      },
    }));
    vi.doMock('../src/channels/email/connection.ts', () => ({
      createEmailConnectionManager: vi.fn(
        (config: { address: string; agentId: string }, password: string) => {
          connections.push({
            address: config.address,
            agentId: config.agentId,
            password,
          });
          return {
            start: vi.fn(async () => {}),
            stop: vi.fn(async () => {}),
          };
        },
      ),
    }));
    vi.doMock('../src/channels/email/inbound.ts', () => ({
      cleanupEmailInboundMedia: vi.fn(async () => {}),
      processInboundEmail: vi.fn(),
    }));

    const { createEmailRuntime } = await import(
      '../src/channels/email/runtime.js'
    );
    const runtime = createEmailRuntime();

    await runtime.initEmail(vi.fn());

    expect(connections).toEqual([
      {
        address: 'main@example.com',
        agentId: 'main',
        password: 'main-password',
      },
      {
        address: 'support@example.com',
        agentId: 'support',
        password: 'support-password',
      },
    ]);
    expect(transports.map((transport) => transport.authUser)).toEqual([
      'main@example.com',
      'support@example.com',
    ]);
  });

  test("routes the top-level mailbox to the email channel's agent", async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_PASSWORD: '',
      EMAIL_TEXT_CHUNK_LIMIT: 50_000,
      getConfigSnapshot: () => ({
        email: {
          ...BASE_EMAIL_CONFIG,
          address: 'main@example.com',
          password: 'main-password',
          accounts: [],
        },
      }),
    }));
    vi.doMock('../src/config/runtime-config.ts', async () => ({
      ...(await vi.importActual('../src/config/runtime-config.ts')),
      resolveChannelAgentId: () => 'hy',
    }));
    vi.doMock('nodemailer', () => ({
      default: {
        createTransport: vi.fn(() => ({
          close: vi.fn(async () => {}),
          verify: vi.fn(async () => {}),
        })),
      },
    }));
    const agentIds: string[] = [];
    vi.doMock('../src/channels/email/connection.ts', () => ({
      createEmailConnectionManager: vi.fn((config: { agentId: string }) => {
        agentIds.push(config.agentId);
        return { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
      }),
    }));
    vi.doMock('../src/channels/email/inbound.ts', () => ({
      cleanupEmailInboundMedia: vi.fn(async () => {}),
      processInboundEmail: vi.fn(),
    }));

    const { createEmailRuntime } = await import(
      '../src/channels/email/runtime.js'
    );
    try {
      await createEmailRuntime().initEmail(vi.fn());
    } finally {
      vi.doUnmock('../src/config/runtime-config.ts');
    }

    expect(agentIds).toEqual(['hy']);
  });

  test('lets an explicit main-agent mailbox override the top-level mailbox', async () => {
    const accounts = [
      {
        ...BASE_EMAIL_CONFIG,
        agentId: 'main',
        address: 'main-agent-row@example.com',
        password: 'row-password',
      },
    ];

    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_PASSWORD: '',
      EMAIL_TEXT_CHUNK_LIMIT: 50_000,
      getConfigSnapshot: () => ({
        email: {
          ...BASE_EMAIL_CONFIG,
          address: 'main@example.com',
          password: 'main-password',
          accounts,
        },
      }),
    }));

    const connections: Array<{ address: string; agentId: string }> = [];

    vi.doMock('nodemailer', () => ({
      default: {
        createTransport: vi.fn(() => ({
          close: vi.fn(async () => {}),
          verify: vi.fn(async () => {}),
        })),
      },
    }));
    vi.doMock('../src/channels/email/connection.ts', () => ({
      createEmailConnectionManager: vi.fn(
        (config: { address: string; agentId: string }) => {
          connections.push({
            address: config.address,
            agentId: config.agentId,
          });
          return {
            start: vi.fn(async () => {}),
            stop: vi.fn(async () => {}),
          };
        },
      ),
    }));
    vi.doMock('../src/channels/email/inbound.ts', () => ({
      cleanupEmailInboundMedia: vi.fn(async () => {}),
      processInboundEmail: vi.fn(),
    }));

    const { createEmailRuntime } = await import(
      '../src/channels/email/runtime.js'
    );
    const runtime = createEmailRuntime();

    await runtime.initEmail(vi.fn());

    expect(connections).toEqual([
      {
        address: 'main-agent-row@example.com',
        agentId: 'main',
      },
    ]);
  });

  test('aborts in-flight handlers during shutdown', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_PASSWORD: 'email-app-password',
      getConfigSnapshot: () => ({
        email: BASE_EMAIL_CONFIG,
      }),
    }));

    const transportClose = vi.fn(async () => {});
    const transportVerify = vi.fn(async () => {});
    const createTransport = vi.fn(() => ({
      close: transportClose,
      verify: transportVerify,
    }));
    let onNewMessages:
      | ((
          messages: Array<{ folder: string; raw: Buffer; uid: number }>,
        ) => Promise<void>)
      | null = null;
    const managerStart = vi.fn(async () => {});
    const managerStop = vi.fn(async () => {});
    const cleanupEmailInboundMedia = vi.fn(async () => {});

    vi.doMock('nodemailer', () => ({
      default: {
        createTransport,
      },
    }));
    vi.doMock('../src/channels/email/connection.ts', () => ({
      createEmailConnectionManager: vi.fn(
        (
          _config: unknown,
          _password: string,
          callback: (
            messages: Array<{ folder: string; raw: Buffer; uid: number }>,
          ) => Promise<void>,
        ) => {
          onNewMessages = callback;
          return {
            start: managerStart,
            stop: managerStop,
          };
        },
      ),
    }));
    vi.doMock('../src/channels/email/inbound.ts', () => ({
      cleanupEmailInboundMedia,
      processInboundEmail: vi.fn(async () => ({
        sessionId: 'email:boss@example.com',
        agentId: 'main',
        guildId: null,
        channelId: 'boss@example.com',
        userId: 'boss@example.com',
        username: 'Boss',
        content: 'hello',
        media: [],
        senderAddress: 'boss@example.com',
        senderName: 'Boss',
        subject: 'Hello',
        threadContext: null,
      })),
    }));

    const { createEmailRuntime } = await import(
      '../src/channels/email/runtime.js'
    );
    const runtime = createEmailRuntime();
    let aborted = false;
    const handlerCompleted = vi.fn();

    await runtime.initEmail(async (...args) => {
      const context = args[8];
      await new Promise<void>((resolve) => {
        const onAbort = () => {
          aborted = true;
          resolve();
        };
        if (context.abortSignal.aborted) {
          onAbort();
          return;
        }
        context.abortSignal.addEventListener('abort', onAbort, { once: true });
      });
      handlerCompleted();
    });

    expect(onNewMessages).not.toBeNull();
    const inboundPromise = onNewMessages?.([
      {
        folder: 'INBOX',
        raw: Buffer.from('raw'),
        uid: 1,
      },
    ]);

    await Promise.resolve();
    await runtime.shutdownEmail();
    await inboundPromise;

    expect(aborted).toBe(true);
    expect(handlerCompleted).toHaveBeenCalledTimes(1);
    expect(managerStop).toHaveBeenCalledTimes(1);
    expect(transportClose).toHaveBeenCalledTimes(1);
    expect(cleanupEmailInboundMedia).toHaveBeenCalledTimes(1);
    await expect(
      runtime.sendToEmail('boss@example.com', 'after shutdown'),
    ).rejects.toThrow('Email runtime shutting down.');
  });

  test('does not resume processing later messages after shutdown completes', async () => {
    vi.doMock('../src/config/config.ts', () => ({
      APP_VERSION: '0.7.1',
      DATA_DIR: path.join(os.tmpdir(), 'hybridclaw-test-data'),
      EMAIL_PASSWORD: 'email-app-password',
      getConfigSnapshot: () => ({
        email: BASE_EMAIL_CONFIG,
      }),
    }));

    const createTransport = vi.fn(() => ({
      close: vi.fn(async () => {}),
      verify: vi.fn(async () => {}),
    }));
    let onNewMessages:
      | ((
          messages: Array<{ folder: string; raw: Buffer; uid: number }>,
        ) => Promise<void>)
      | null = null;

    vi.doMock('nodemailer', () => ({
      default: {
        createTransport,
      },
    }));
    vi.doMock('../src/channels/email/connection.ts', () => ({
      createEmailConnectionManager: vi.fn(
        (
          _config: unknown,
          _password: string,
          callback: (
            messages: Array<{ folder: string; raw: Buffer; uid: number }>,
          ) => Promise<void>,
        ) => {
          onNewMessages = callback;
          return {
            start: vi.fn(async () => {}),
            stop: vi.fn(async () => {}),
          };
        },
      ),
    }));
    vi.doMock('../src/channels/email/inbound.ts', () => ({
      cleanupEmailInboundMedia: vi.fn(async () => {}),
      processInboundEmail: vi.fn(async (raw: Buffer) => {
        const id = raw.toString('utf8');
        return {
          sessionId: 'email:boss@example.com',
          agentId: 'main',
          guildId: null,
          channelId: 'boss@example.com',
          userId: 'boss@example.com',
          username: 'Boss',
          content: `hello ${id}`,
          media: [],
          senderAddress: 'boss@example.com',
          senderName: 'Boss',
          subject: 'Hello',
          threadContext: null,
        };
      }),
    }));

    const { createEmailRuntime } = await import(
      '../src/channels/email/runtime.js'
    );
    const runtime = createEmailRuntime();
    const handledContents: string[] = [];

    await runtime.initEmail(async (...args) => {
      const content = args[5];
      const context = args[8];
      handledContents.push(content);
      if (content !== 'hello first') return;
      await new Promise<void>((resolve) => {
        const onAbort = () => resolve();
        if (context.abortSignal.aborted) {
          onAbort();
          return;
        }
        context.abortSignal.addEventListener('abort', onAbort, { once: true });
      });
    });

    expect(onNewMessages).not.toBeNull();
    const inboundPromise = onNewMessages?.([
      {
        folder: 'INBOX',
        raw: Buffer.from('first'),
        uid: 1,
      },
      {
        folder: 'INBOX',
        raw: Buffer.from('second'),
        uid: 2,
      },
    ]);

    await Promise.resolve();
    await runtime.shutdownEmail();
    await inboundPromise;

    expect(handledContents).toEqual(['hello first']);
  });
});
