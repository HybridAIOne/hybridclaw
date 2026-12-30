import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';

import { expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const makeTempDir = useTempDir();

function trackTempDirFromMediaPath(filePath: string | null | undefined): void {
  if (!filePath) return;
  makeTempDir.track(path.dirname(filePath));
}

async function importAttachmentsModule(
  configOverrides: Record<string, unknown> = {},
) {
  vi.resetModules();
  const dataDir = makeTempDir('hybridclaw-msteams-cache-');
  const baseConfig = {
    CONTAINER_SANDBOX_MODE: 'host',
    DATA_DIR: dataDir,
    HYBRIDAI_API_KEY: '',
    HYBRIDAI_BASE_URL: '',
    MSTEAMS_APP_ID: 'teams-app-id',
    MSTEAMS_APP_PASSWORD: 'teams-secret',
    MSTEAMS_MEDIA_ALLOW_HOSTS: [
      '*.teams.microsoft.com',
      '*.trafficmanager.net',
      '*.blob.core.windows.net',
      'asm.skype.com',
    ],
    MSTEAMS_MEDIA_AUTH_ALLOW_HOSTS: [
      'graph.microsoft.com',
      '*.teams.microsoft.com',
    ],
    MSTEAMS_MEDIA_MAX_MB: 20,
    MSTEAMS_TENANT_ID: 'teams-tenant-id',
  };
  vi.doMock('../src/config/config.js', () => ({
    ...baseConfig,
    ...configOverrides,
  }));
  return import('../src/channels/msteams/attachments.js');
}

useCleanMocks({
  restoreAllMocks: true,
  resetModules: true,
  unstubAllGlobals: true,
});

test('buildTeamsUploadedFileAttachment uploads the file through Bot Framework', async () => {
  const { buildTeamsUploadedFileAttachment } = await importAttachmentsModule();
  const tempDir = makeTempDir('hybridclaw-msteams-');
  const filePath = path.join(tempDir, 'hybridclaw-homepage.png');
  fs.writeFileSync(filePath, Buffer.from([1, 2, 3, 4]));

  const uploadAttachment = vi.fn(async () => ({
    data: { id: 'attachment-123' },
  }));
  const connectorKey = Symbol('ConnectorClientKey');
  const turnContext = {
    activity: {
      conversation: { id: 'conversation-123' },
      serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
    },
    adapter: {
      ConnectorClientKey: connectorKey,
    },
    turnState: new Map([
      [
        connectorKey,
        {
          httpClient: { request: uploadAttachment },
        },
      ],
    ]),
  };

  const attachment = await buildTeamsUploadedFileAttachment({
    turnContext: turnContext as never,
    filePath,
    mimeType: 'image/png',
  });

  expect(uploadAttachment).toHaveBeenCalledWith({
    method: 'POST',
    url: 'v3/conversations/conversation-123/attachments',
    data: {
      name: 'hybridclaw-homepage.png',
      originalBase64: Buffer.from([1, 2, 3, 4]).toString('base64'),
      thumbnailBase64: '',
      type: 'image/png',
    },
  });
  expect(attachment).toEqual({
    contentType: 'image/png',
    contentUrl:
      'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/attachment-123/views/original',
    name: 'hybridclaw-homepage.png',
  });
});

test('buildTeamsUploadedFileAttachment inlines small images for personal chats', async () => {
  const { buildTeamsUploadedFileAttachment } = await importAttachmentsModule();
  const tempDir = makeTempDir('hybridclaw-msteams-');
  const filePath = path.join(tempDir, 'hybridclaw-homepage.png');
  fs.writeFileSync(filePath, Buffer.from([1, 2, 3, 4]));

  const uploadAttachment = vi.fn(async () => ({
    data: { id: 'attachment-123' },
  }));
  const connectorKey = Symbol('ConnectorClientKey');
  const turnContext = {
    activity: {
      conversation: {
        id: 'conversation-123',
        conversationType: 'personal',
      },
      serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
    },
    adapter: {
      ConnectorClientKey: connectorKey,
    },
    turnState: new Map([
      [
        connectorKey,
        {
          httpClient: { request: uploadAttachment },
        },
      ],
    ]),
  };

  const attachment = await buildTeamsUploadedFileAttachment({
    turnContext: turnContext as never,
    filePath,
    mimeType: 'image/png',
  });

  expect(uploadAttachment).not.toHaveBeenCalled();
  expect(attachment).toEqual({
    contentType: 'image/png',
    contentUrl: `data:image/png;base64,${Buffer.from([1, 2, 3, 4]).toString(
      'base64',
    )}`,
    name: 'hybridclaw-homepage.png',
  });
});

test('buildTeamsUploadedFileAttachment still inlines tall personal images under 4 MB', async () => {
  const { buildTeamsUploadedFileAttachment } = await importAttachmentsModule();
  const tempDir = makeTempDir('hybridclaw-msteams-');
  const filePath = path.join(tempDir, 'hybridclaw-homepage.png');
  const fileBuffer = Buffer.alloc(2_000_000, 1);
  fs.writeFileSync(filePath, fileBuffer);

  const uploadAttachment = vi.fn(async () => ({
    data: { id: 'attachment-123' },
  }));
  const connectorKey = Symbol('ConnectorClientKey');
  const turnContext = {
    activity: {
      conversation: {
        id: 'conversation-123',
        conversationType: 'personal',
      },
      serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
    },
    adapter: {
      ConnectorClientKey: connectorKey,
    },
    turnState: new Map([
      [
        connectorKey,
        {
          httpClient: { request: uploadAttachment },
        },
      ],
    ]),
  };

  const attachment = await buildTeamsUploadedFileAttachment({
    turnContext: turnContext as never,
    filePath,
    mimeType: 'image/png',
  });

  expect(uploadAttachment).not.toHaveBeenCalled();
  expect(attachment).toEqual({
    contentType: 'image/png',
    contentUrl: `data:image/png;base64,${fileBuffer.toString('base64')}`,
    name: 'hybridclaw-homepage.png',
  });
});

test('buildTeamsUploadedFileAttachment uses a file consent card for personal non-image files', async () => {
  const { buildTeamsUploadedFileAttachment } = await importAttachmentsModule();
  const tempDir = makeTempDir('hybridclaw-msteams-');
  const filePath = path.join(tempDir, 'report.pdf');
  fs.writeFileSync(filePath, Buffer.from([1, 2, 3, 4]));

  const uploadAttachment = vi.fn(async () => ({
    data: { id: 'attachment-123' },
  }));
  const connectorKey = Symbol('ConnectorClientKey');
  const turnContext = {
    activity: {
      conversation: {
        id: 'conversation-123',
        conversationType: 'personal',
      },
      serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
    },
    adapter: {
      ConnectorClientKey: connectorKey,
    },
    turnState: new Map([
      [
        connectorKey,
        {
          httpClient: { request: uploadAttachment },
        },
      ],
    ]),
  };

  const attachment = await buildTeamsUploadedFileAttachment({
    turnContext: turnContext as never,
    filePath,
    mimeType: 'application/pdf',
  });

  expect(uploadAttachment).not.toHaveBeenCalled();
  expect(attachment).toMatchObject({
    contentType: 'application/vnd.microsoft.teams.card.file.consent',
    name: 'report.pdf',
    content: expect.objectContaining({
      sizeInBytes: 4,
      acceptContext: expect.objectContaining({
        filename: 'report.pdf',
        uploadId: expect.any(String),
      }),
      declineContext: expect.objectContaining({
        filename: 'report.pdf',
        uploadId: expect.any(String),
      }),
    }),
  });
});

test('buildTeamsUploadedFileAttachment rejects non-image files outside personal chats', async () => {
  const { buildTeamsUploadedFileAttachment } = await importAttachmentsModule();
  const tempDir = makeTempDir('hybridclaw-msteams-');
  const filePath = path.join(tempDir, 'report.pdf');
  fs.writeFileSync(filePath, Buffer.from('%PDF-1.7'));

  const connectorKey = Symbol('ConnectorClientKey');
  const turnContext = {
    activity: {
      conversation: {
        id: 'conversation-123',
        conversationType: 'groupChat',
      },
      serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
    },
    adapter: {
      ConnectorClientKey: connectorKey,
    },
    turnState: new Map([
      [
        connectorKey,
        {
          httpClient: {
            request: vi.fn(async () => ({ data: { id: 'attachment-123' } })),
          },
        },
      ],
    ]),
  };

  await expect(
    buildTeamsUploadedFileAttachment({
      turnContext: turnContext as never,
      filePath,
      mimeType: 'application/pdf',
    }),
  ).rejects.toThrow(
    'Teams bot file delivery is supported only in personal chats.',
  );
  expect(
    (
      turnContext.turnState.get(connectorKey) as {
        httpClient: { request: ReturnType<typeof vi.fn> };
      }
    ).httpClient.request,
  ).not.toHaveBeenCalled();
});

test('buildTeamsUploadedFileAttachment infers personal chat when Teams omits conversationType', async () => {
  const { buildTeamsUploadedFileAttachment } = await importAttachmentsModule();
  const tempDir = makeTempDir('hybridclaw-msteams-');
  const filePath = path.join(tempDir, 'report.pdf');
  fs.writeFileSync(filePath, Buffer.from('%PDF-1.7'));

  const uploadAttachment = vi.fn(async () => ({
    data: { id: 'attachment-123' },
  }));
  const connectorKey = Symbol('ConnectorClientKey');
  const turnContext = {
    activity: {
      conversation: { id: 'conversation-123' },
      channelData: {},
      serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
    },
    adapter: {
      ConnectorClientKey: connectorKey,
    },
    turnState: new Map([
      [
        connectorKey,
        {
          httpClient: { request: uploadAttachment },
        },
      ],
    ]),
  };

  const attachment = await buildTeamsUploadedFileAttachment({
    turnContext: turnContext as never,
    filePath,
    mimeType: 'application/pdf',
  });

  expect(uploadAttachment).not.toHaveBeenCalled();
  expect(attachment).toMatchObject({
    contentType: 'application/vnd.microsoft.teams.card.file.consent',
    name: 'report.pdf',
  });
});

test('maybeHandleMSTeamsFileConsentInvoke uploads the pending file and sends a file info card', async () => {
  const {
    buildTeamsUploadedFileAttachment,
    maybeHandleMSTeamsFileConsentInvoke,
  } = await importAttachmentsModule();
  const tempDir = makeTempDir('hybridclaw-msteams-');
  const filePath = path.join(tempDir, 'report.pdf');
  fs.writeFileSync(filePath, Buffer.from([1, 2, 3, 4]));

  const connectorKey = Symbol('ConnectorClientKey');
  const seedTurnContext = {
    activity: {
      conversation: {
        id: 'conversation-123',
        conversationType: 'personal',
      },
      serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
    },
    adapter: {
      ConnectorClientKey: connectorKey,
    },
    turnState: new Map([
      [
        connectorKey,
        {
          httpClient: {
            request: vi.fn(async () => ({ data: { id: 'attachment-123' } })),
          },
        },
      ],
    ]),
  };

  const consentCard = await buildTeamsUploadedFileAttachment({
    turnContext: seedTurnContext as never,
    filePath,
    mimeType: 'application/pdf',
  });
  const uploadId = String(
    (consentCard as { content?: { acceptContext?: { uploadId?: string } } })
      .content?.acceptContext?.uploadId || '',
  );

  const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const sendActivity = vi.fn(async () => ({ id: 'reply-1' }));
  const deleteActivity = vi.fn(async () => {});
  const handled = await maybeHandleMSTeamsFileConsentInvoke({
    activity: {
      type: 'invoke',
      name: 'fileConsent/invoke',
      conversation: { id: 'conversation-123' },
      replyToId: 'consent-card-1',
      value: {
        type: 'fileUpload',
        action: 'accept',
        context: {
          uploadId,
        },
        uploadInfo: {
          uploadUrl: 'https://upload.example.com/file',
          contentUrl: 'https://download.example.com/file',
          uniqueId: 'unique-file-id',
          fileType: 'pdf',
          name: 'report.pdf',
        },
      },
    },
    sendActivity,
    deleteActivity,
  } as never);

  expect(handled).toBe(true);
  expect(deleteActivity).toHaveBeenCalledWith('consent-card-1');
  expect(fetchMock).toHaveBeenCalledWith(
    'https://upload.example.com/file',
    expect.objectContaining({
      method: 'PUT',
      headers: expect.objectContaining({
        'content-range': 'bytes 0-3/4',
        'content-type': 'application/pdf',
      }),
      signal: expect.any(AbortSignal),
    }),
  );
  expect(sendActivity).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      type: 'invokeResponse',
      value: { status: 200 },
    }),
  );
  expect(sendActivity).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      type: 'message',
      attachments: [
        expect.objectContaining({
          contentType: 'application/vnd.microsoft.teams.card.file.info',
          contentUrl: 'https://download.example.com/file',
          name: 'report.pdf',
        }),
      ],
    }),
  );
});

test('maybeHandleMSTeamsFileConsentInvoke clears the consent card when declined', async () => {
  const {
    buildTeamsUploadedFileAttachment,
    maybeHandleMSTeamsFileConsentInvoke,
  } = await importAttachmentsModule();
  const tempDir = makeTempDir('hybridclaw-msteams-');
  const filePath = path.join(tempDir, 'report.pdf');
  fs.writeFileSync(filePath, Buffer.from([1, 2, 3, 4]));

  const consentCard = await buildTeamsUploadedFileAttachment({
    turnContext: {
      activity: {
        conversation: {
          id: 'conversation-123',
          conversationType: 'personal',
        },
        serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
      },
    } as never,
    filePath,
    mimeType: 'application/pdf',
  });
  const uploadId = String(
    (consentCard as { content?: { declineContext?: { uploadId?: string } } })
      .content?.declineContext?.uploadId || '',
  );

  const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const sendActivity = vi.fn(async () => ({ id: 'reply-1' }));
  const deleteActivity = vi.fn(async () => {});
  const handled = await maybeHandleMSTeamsFileConsentInvoke({
    activity: {
      type: 'invoke',
      name: 'fileConsent/invoke',
      conversation: { id: 'conversation-123' },
      replyToId: 'consent-card-1',
      value: {
        type: 'fileUpload',
        action: 'decline',
        context: { uploadId },
      },
    },
    sendActivity,
    deleteActivity,
  } as never);

  expect(handled).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(deleteActivity).toHaveBeenCalledWith('consent-card-1');
  expect(sendActivity).toHaveBeenNthCalledWith(
    2,
    'Skipped sending report.pdf.',
  );
});

test('buildTeamsAttachmentContext accepts direct Microsoft CDN image attachments', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule();
  const fetchMock = vi.fn(
    async () =>
      new Response(Buffer.from([1, 2, 3]), {
        status: 200,
        headers: {
          'content-length': '3',
          'content-type': 'image/png',
        },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'image/png',
          contentUrl:
            'https://smba.trafficmanager.net/de/tenant-id/attachments/image.png',
          name: 'image.png',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(fetchMock).toHaveBeenCalledWith(
    'https://smba.trafficmanager.net/de/tenant-id/attachments/image.png',
    expect.objectContaining({
      headers: {
        Accept: '*/*',
      },
    }),
  );
  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: 'https://smba.trafficmanager.net/de/tenant-id/attachments/image.png',
    originalUrl:
      'https://smba.trafficmanager.net/de/tenant-id/attachments/image.png',
    mimeType: 'image/png',
    sizeBytes: 3,
    filename: 'image.png',
  });
  expect(media[0]?.path || '').toContain('uploaded-media-cache');
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(Buffer.from([1, 2, 3]));
});

test('buildTeamsAttachmentContext uses attachment content tokens for direct Teams contentUrl images', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    MSTEAMS_MEDIA_ALLOW_HOSTS: ['graph.microsoft.com'],
    MSTEAMS_MEDIA_AUTH_ALLOW_HOSTS: ['graph.microsoft.com'],
  });
  const fetchMock = vi.fn(
    async (_url: string, init?: RequestInit) =>
      new Response(Buffer.from([24, 25, 26]), {
        status: 200,
        headers: {
          'content-length': '3',
          'content-type': 'image/png',
          'x-auth-header':
            typeof init?.headers === 'object' &&
            init.headers &&
            'Authorization' in init.headers
              ? String(
                  (init.headers as Record<string, string>).Authorization || '',
                )
              : '',
        },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'image/*',
          contentUrl:
            'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/example/views/original',
          content: {
            token: 'attachment-token',
          },
          name: 'teams-upload.png',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledWith(
    'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/example/views/original',
    expect.objectContaining({
      headers: expect.objectContaining({
        Accept: '*/*',
        Authorization: 'Bearer attachment-token',
      }),
    }),
  );
  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: 'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/example/views/original',
    originalUrl:
      'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/example/views/original',
    mimeType: 'image/png',
    sizeBytes: 3,
    filename: 'teams-upload.png',
  });
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(
    Buffer.from([24, 25, 26]),
  );
});

test('buildTeamsAttachmentContext extracts Teams file download info attachments', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule();
  const fetchMock = vi.fn(
    async () =>
      new Response(Buffer.from([4, 5, 6, 7]), {
        status: 200,
        headers: {
          'content-length': '4',
          'content-type': 'image/png',
        },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'application/vnd.microsoft.teams.file.download.info',
          content: {
            downloadUrl:
              'https://contoso.blob.core.windows.net/teams/chat-image.png?sig=test',
            fileName: 'chat-image.png',
            fileType: 'png',
            size: 1234,
          },
          name: 'chat-image.png',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: 'https://contoso.blob.core.windows.net/teams/chat-image.png?sig=test',
    originalUrl:
      'https://contoso.blob.core.windows.net/teams/chat-image.png?sig=test',
    mimeType: 'image/png',
    sizeBytes: 4,
    filename: 'chat-image.png',
  });
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(
    Buffer.from([4, 5, 6, 7]),
  );
});

test('buildTeamsAttachmentContext recognizes console-compatible document uploads', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule();
  const markdown = Buffer.from('# Project notes\n\nShip the Teams upload.');
  const fetchMock = vi.fn(
    async () =>
      new Response(markdown, {
        status: 200,
        headers: {
          'content-length': String(markdown.length),
          'content-type': 'application/octet-stream',
        },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'application/vnd.microsoft.teams.file.download.info',
          content: {
            downloadUrl:
              'https://contoso.blob.core.windows.net/teams/project-notes.md?sig=test',
            fileName: 'project-notes.md',
            fileType: 'md',
          },
          name: 'project-notes.md',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: 'https://contoso.blob.core.windows.net/teams/project-notes.md?sig=test',
    originalUrl:
      'https://contoso.blob.core.windows.net/teams/project-notes.md?sig=test',
    mimeType: 'text/markdown',
    sizeBytes: markdown.length,
    filename: 'project-notes.md',
  });
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(markdown);
});

test('buildTeamsAttachmentContext extracts inline html image urls', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule();
  const fetchMock = vi.fn(
    async () =>
      new Response(Buffer.from([8, 9]), {
        status: 200,
        headers: {
          'content-length': '2',
          'content-type': 'image/png',
        },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'text/html',
          content:
            '<div><img src="https://asm.skype.com/v1/objects/example/views/imgpsh_fullsize" /></div>',
          name: 'inline-image',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: 'https://asm.skype.com/v1/objects/example/views/imgpsh_fullsize',
    originalUrl:
      'https://asm.skype.com/v1/objects/example/views/imgpsh_fullsize',
    mimeType: 'image/png',
    sizeBytes: 2,
    filename: 'inline-image',
  });
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(Buffer.from([8, 9]));
});

test('buildTeamsAttachmentContext stages supported data url images locally', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    MSTEAMS_MEDIA_MAX_MB: 1,
  });

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'image/png',
          contentUrl: `data:image/png;base64,${Buffer.from([1, 2, 3]).toString(
            'base64',
          )}`,
          name: 'inline-image.png',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: expect.stringContaining('data:image/png;base64,'),
    originalUrl: expect.stringContaining('data:image/png;base64,'),
    mimeType: 'image/png',
    sizeBytes: 3,
    filename: 'inline-image.png',
  });
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(Buffer.from([1, 2, 3]));
});

test('buildTeamsAttachmentContext rejects oversized data url images before writing them to disk', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    MSTEAMS_MEDIA_MAX_MB: 1,
  });
  const writeFileSpy = vi.spyOn(fsPromises, 'writeFile');
  const oversizedBuffer = Buffer.alloc(1_048_577, 1);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'image/png',
          contentUrl: `data:image/png;base64,${oversizedBuffer.toString(
            'base64',
          )}`,
          name: 'too-large-inline-image.png',
        },
      ],
    },
  });

  expect(media).toEqual([]);
  expect(writeFileSpy).not.toHaveBeenCalled();
});

test('buildTeamsAttachmentContext streams remote files and removes oversized partial downloads', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    MSTEAMS_MEDIA_MAX_MB: 1,
  });
  const oversizedBuffer = Buffer.alloc(1_048_577, 1);
  const response = new Response(oversizedBuffer, {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
    },
  });
  const arrayBufferSpy = vi.spyOn(response, 'arrayBuffer');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response),
  );

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'application/vnd.microsoft.teams.file.download.info',
          content: {
            downloadUrl:
              'https://contoso.blob.core.windows.net/teams/too-large.pdf?sig=test',
            fileName: 'too-large.pdf',
            fileType: 'pdf',
          },
          name: 'too-large.pdf',
        },
      ],
    },
  });

  expect(media).toHaveLength(1);
  expect(media[0]).toMatchObject({
    path: null,
    filename: 'too-large.pdf',
    unavailableReason:
      'larger than the 1 MB Teams attachment limit; sending the same file again will not help',
  });
  expect(arrayBufferSpy).not.toHaveBeenCalled();
});

test('buildTeamsAttachmentContext retries Teams media downloads with auth for Teams hosts', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    MSTEAMS_MEDIA_ALLOW_HOSTS: ['*.teams.microsoft.com'],
    MSTEAMS_MEDIA_AUTH_ALLOW_HOSTS: ['graph.microsoft.com'],
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('', {
        status: 403,
        statusText: 'Forbidden',
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'teams-access-token',
          expires_in: 3600,
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
          },
        },
      ),
    )
    .mockResolvedValueOnce(
      new Response(Buffer.from([10, 11, 12]), {
        status: 200,
        headers: {
          'content-length': '3',
          'content-type': 'image/png',
        },
      }),
    );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'image/png',
          contentUrl:
            'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgpsh_fullsize',
          name: 'teams-image.png',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgpsh_fullsize',
    expect.objectContaining({
      headers: {
        Accept: '*/*',
      },
    }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    'https://login.microsoftonline.com/teams-tenant-id/oauth2/v2.0/token',
    expect.objectContaining({
      body: expect.stringContaining(
        'scope=https%3A%2F%2Fapi.botframework.com%2F.default',
      ),
      method: 'POST',
      signal: expect.any(AbortSignal),
    }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    3,
    'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgpsh_fullsize',
    expect.objectContaining({
      headers: expect.objectContaining({
        Accept: '*/*',
        Authorization: 'Bearer teams-access-token',
      }),
      signal: expect.any(AbortSignal),
    }),
  );
  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: 'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgpsh_fullsize',
    originalUrl:
      'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgpsh_fullsize',
    mimeType: 'image/png',
    sizeBytes: 3,
    filename: 'teams-image.png',
  });
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(
    Buffer.from([10, 11, 12]),
  );
});

test('buildTeamsAttachmentContext evicts stale OAuth tokens before requesting a fresh one', async () => {
  vi.useFakeTimers();
  try {
    const { buildTeamsAttachmentContext } = await importAttachmentsModule({
      MSTEAMS_MEDIA_ALLOW_HOSTS: ['*.teams.microsoft.com'],
      MSTEAMS_MEDIA_AUTH_ALLOW_HOSTS: ['graph.microsoft.com'],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('', {
          status: 403,
          statusText: 'Forbidden',
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'teams-access-token-1',
            expires_in: 120,
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from([1, 2, 3]), {
          status: 200,
          headers: {
            'content-length': '3',
            'content-type': 'image/png',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response('', {
          status: 403,
          statusText: 'Forbidden',
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'teams-access-token-2',
            expires_in: 120,
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from([4, 5, 6]), {
          status: 200,
          headers: {
            'content-length': '3',
            'content-type': 'image/png',
          },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const activity = {
      attachments: [
        {
          contentType: 'image/png',
          contentUrl:
            'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgpsh_fullsize',
          name: 'teams-image.png',
        },
      ],
    };

    const firstMedia = await buildTeamsAttachmentContext({ activity });
    trackTempDirFromMediaPath(firstMedia[0]?.path);

    await vi.advanceTimersByTimeAsync(61_000);

    const secondMedia = await buildTeamsAttachmentContext({ activity });
    trackTempDirFromMediaPath(secondMedia[0]?.path);

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://login.microsoftonline.com/teams-tenant-id/oauth2/v2.0/token',
      expect.objectContaining({
        body: expect.stringContaining(
          'scope=https%3A%2F%2Fapi.botframework.com%2F.default',
        ),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      'https://login.microsoftonline.com/teams-tenant-id/oauth2/v2.0/token',
      expect.objectContaining({
        body: expect.stringContaining(
          'scope=https%3A%2F%2Fapi.botframework.com%2F.default',
        ),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgpsh_fullsize',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer teams-access-token-2',
        }),
      }),
    );
  } finally {
    vi.useRealTimers();
  }
});

test('buildTeamsAttachmentContext retries Bot Framework attachment downloads with auth for trafficmanager hosts', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    MSTEAMS_MEDIA_ALLOW_HOSTS: ['graph.microsoft.com'],
    MSTEAMS_MEDIA_AUTH_ALLOW_HOSTS: ['graph.microsoft.com'],
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('', {
        status: 401,
        statusText: 'Unauthorized',
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'botframework-access-token',
          expires_in: 3600,
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
          },
        },
      ),
    )
    .mockResolvedValueOnce(
      new Response(Buffer.from([21, 22, 23]), {
        status: 200,
        headers: {
          'content-length': '3',
          'content-type': 'image/png',
        },
      }),
    );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'image/*',
          contentUrl:
            'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/attachment-123/views/original',
          name: 'original',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/attachment-123/views/original',
    expect.objectContaining({
      headers: {
        Accept: '*/*',
      },
    }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    'https://login.microsoftonline.com/teams-tenant-id/oauth2/v2.0/token',
    expect.objectContaining({
      body: expect.stringContaining(
        'scope=https%3A%2F%2Fapi.botframework.com%2F.default',
      ),
      method: 'POST',
      signal: expect.any(AbortSignal),
    }),
  );
  expect(fetchMock).toHaveBeenNthCalledWith(
    3,
    'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/attachment-123/views/original',
    expect.objectContaining({
      headers: expect.objectContaining({
        Accept: '*/*',
        Authorization: 'Bearer botframework-access-token',
      }),
      signal: expect.any(AbortSignal),
    }),
  );
  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: 'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/attachment-123/views/original',
    originalUrl:
      'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/attachment-123/views/original',
    mimeType: 'image/png',
    sizeBytes: 3,
    filename: 'original',
  });
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(
    Buffer.from([21, 22, 23]),
  );
});

test('buildTeamsAttachmentContext sniffs image uploads when Teams returns application/octet-stream', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    MSTEAMS_MEDIA_ALLOW_HOSTS: ['graph.microsoft.com'],
    MSTEAMS_MEDIA_AUTH_ALLOW_HOSTS: ['graph.microsoft.com'],
  });
  const pngBuffer = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03,
  ]);
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('', {
        status: 401,
        statusText: 'Unauthorized',
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'botframework-access-token',
          expires_in: 3600,
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
          },
        },
      ),
    )
    .mockResolvedValueOnce(
      new Response(pngBuffer, {
        status: 200,
        headers: {
          'content-length': String(pngBuffer.length),
          'content-type': 'application/octet-stream',
        },
      }),
    );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'application/octet-stream',
          contentUrl:
            'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/attachment-456/views/original',
          name: 'original',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: 'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/attachment-456/views/original',
    originalUrl:
      'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/attachment-456/views/original',
    mimeType: 'image/png',
    sizeBytes: pngBuffer.length,
    filename: 'original',
  });
  expect(media[0]?.path || '').toContain('uploaded-media-cache');
  expect(path.basename(media[0]?.path || '')).toMatch(/-original\.png$/);
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(pngBuffer);
});

test('buildTeamsAttachmentContext extracts Teams image attachments from content.downloadUrl', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    MSTEAMS_MEDIA_ALLOW_HOSTS: ['graph.microsoft.com'],
    MSTEAMS_MEDIA_AUTH_ALLOW_HOSTS: ['graph.microsoft.com'],
  });
  const fetchMock = vi.fn(
    async (_url: string, init?: RequestInit) =>
      new Response(Buffer.from([13, 14, 15]), {
        status: 200,
        headers: {
          'content-length': '3',
          'content-type': 'image/png',
          'x-auth-header':
            typeof init?.headers === 'object' &&
            init.headers &&
            'Authorization' in init.headers
              ? String(
                  (init.headers as Record<string, string>).Authorization || '',
                )
              : '',
        },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'image/*',
          content: {
            downloadUrl:
              'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgo',
            fileName: 'teams-upload.png',
            fileType: 'png',
            token: 'attachment-token',
          },
          name: 'teams-upload',
        },
        {
          contentType: 'text/html',
          content:
            '<div><img src="https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgo" /></div>',
          name: 'html-fallback',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledWith(
    'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgo',
    expect.objectContaining({
      headers: expect.objectContaining({
        Accept: '*/*',
        Authorization: 'Bearer attachment-token',
      }),
    }),
  );
  expect(media).toHaveLength(1);
  expect(media[0]).toEqual({
    path: expect.any(String),
    url: 'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgo',
    originalUrl:
      'https://de-prod.asyncgw.teams.microsoft.com/v1/objects/example/views/imgo',
    mimeType: 'image/png',
    sizeBytes: 3,
    filename: 'teams-upload.png',
  });
  expect(fs.readFileSync(media[0]?.path || '')).toEqual(
    Buffer.from([13, 14, 15]),
  );
});

test('buildTeamsAttachmentContext preserves Unicode filenames when staging media', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule();
  const fetchMock = vi.fn(
    async () =>
      new Response(Buffer.from([31, 32, 33]), {
        status: 200,
        headers: {
          'content-length': '3',
          'content-type': 'image/png',
        },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'image/png',
          contentUrl:
            'https://smba.trafficmanager.net/de/tenant-id/attachments/image.png',
          name: 'Überblick_日本語.png',
        },
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);

  expect(media).toHaveLength(1);
  expect(media[0]?.filename).toBe('Überblick_日本語.png');
  expect(media[0]?.path || '').toContain('uploaded-media-cache');
  expect(path.basename(media[0]?.path || '')).toMatch(
    /-Überblick_日本語\.png$/,
  );
});

test('buildTeamsAttachmentContext retries a transient download failure and stages the file on success', async () => {
  vi.useFakeTimers();
  try {
    const { buildTeamsAttachmentContext } = await importAttachmentsModule();
    const { logger } = await import('../src/logger.js');
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('upstream error', {
          status: 502,
          statusText: 'Bad Gateway',
        }),
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from([1, 2, 3]), {
          status: 200,
          headers: {
            'content-length': '3',
            'content-type': 'image/png',
          },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const pending = buildTeamsAttachmentContext({
      activity: {
        attachments: [
          {
            contentType: 'image/*',
            contentUrl:
              'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/att-1/views/original',
            name: 'original',
          },
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const media = await pending;
    trackTempDirFromMediaPath(media[0]?.path);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(media).toHaveLength(1);
    expect(media[0]?.path || '').toContain('uploaded-media-cache');
    expect(media[0]?.mimeType).toBe('image/png');
    expect(media[0]?.unavailableReason).toBeUndefined();
    expect(fs.readFileSync(media[0]?.path || '')).toEqual(
      Buffer.from([1, 2, 3]),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test('buildTeamsAttachmentContext marks the attachment unavailable and warns once retries are exhausted', async () => {
  vi.useFakeTimers();
  try {
    const { buildTeamsAttachmentContext } = await importAttachmentsModule();
    const { logger } = await import('../src/logger.js');
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn(
      async () =>
        new Response('upstream error', {
          status: 502,
          statusText: 'Bad Gateway',
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const attachmentUrl =
      'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/att-1/views/original';
    const pending = buildTeamsAttachmentContext({
      activity: {
        attachments: [
          {
            contentType: 'image/*',
            contentUrl: attachmentUrl,
            name: 'original',
          },
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const media = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({
      path: null,
      url: attachmentUrl,
      sizeBytes: 0,
      filename: 'original',
      unavailableReason:
        'Teams attachment fetch failed (502 Bad Gateway); sending it again may work',
    });
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        attempts: 3,
        name: 'original',
        error: 'Teams attachment fetch failed (502 Bad Gateway)',
      }),
      'Teams attachment download failed after retries; the agent will not see this attachment',
    );
  } finally {
    vi.useRealTimers();
  }
});

test('buildTeamsAttachmentContext does not retry an attachment that exceeds the media limit', async () => {
  vi.useFakeTimers();
  try {
    const { buildTeamsAttachmentContext } = await importAttachmentsModule();
    const { logger } = await import('../src/logger.js');
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn(
      async () =>
        new Response(Buffer.alloc(16), {
          status: 200,
          headers: {
            'content-length': String(21 * 1024 * 1024),
            'content-type': 'image/png',
          },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const pending = buildTeamsAttachmentContext({
      activity: {
        attachments: [
          {
            contentType: 'image/*',
            contentUrl:
              'https://smba.trafficmanager.net/de/tenant-id/v3/attachments/att-1/views/original',
            name: 'original',
          },
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const media = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({
      path: null,
      filename: 'original',
      unavailableReason:
        'larger than the 20 MB Teams attachment limit; sending the same file again will not help',
    });
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'original' }),
      'Skipping Teams attachment that exceeds configured media limit',
    );
  } finally {
    vi.useRealTimers();
  }
});

test('buildTeamsAttachmentContext skips the download when Teams reports a size over the limit', async () => {
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    MSTEAMS_MEDIA_MAX_MB: 1,
  });
  const { logger } = await import('../src/logger.js');
  const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);

  const media = await buildTeamsAttachmentContext({
    activity: {
      attachments: [
        {
          contentType: 'application/vnd.microsoft.teams.file.download.info',
          content: {
            downloadUrl:
              'https://contoso.blob.core.windows.net/teams/huge.pdf?sig=test',
            fileName: 'huge.pdf',
            fileType: 'pdf',
            size: 5 * 1024 * 1024,
          },
          contentUrl: 'https://contoso.sharepoint.com/sites/x/huge.pdf',
          name: 'huge.pdf',
        },
      ],
    },
  });

  expect(fetchMock).not.toHaveBeenCalled();
  expect(media).toHaveLength(1);
  expect(media[0]).toMatchObject({
    path: null,
    url: 'https://contoso.blob.core.windows.net/teams/huge.pdf?sig=test',
    filename: 'huge.pdf',
    sizeBytes: 5 * 1024 * 1024,
    unavailableReason:
      'larger than the 1 MB Teams attachment limit; sending the same file again will not help',
  });
  expect(warnSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      filename: 'huge.pdf',
      sizeBytes: 5 * 1024 * 1024,
    }),
    'Skipping Teams attachment that exceeds configured media limit',
  );
});

test('buildTeamsAttachmentContext does not fetch contentUrl after the download info fetch already failed', async () => {
  vi.useFakeTimers();
  try {
    const { buildTeamsAttachmentContext } = await importAttachmentsModule();
    const { logger } = await import('../src/logger.js');
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn(
      async () =>
        new Response('upstream error', {
          status: 502,
          statusText: 'Bad Gateway',
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const pending = buildTeamsAttachmentContext({
      activity: {
        attachments: [
          {
            contentType: 'application/vnd.microsoft.teams.file.download.info',
            content: {
              downloadUrl:
                'https://contoso.blob.core.windows.net/teams/report.pdf?sig=test',
              fileName: 'report.pdf',
              fileType: 'pdf',
            },
            contentUrl: 'https://contoso.sharepoint.com/sites/x/report.pdf',
            name: 'report.pdf',
          },
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    const media = await pending;

    // Three attempts for the download URL, none for the contentUrl.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).toContain('blob.core.windows.net');
    }
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({
      path: null,
      filename: 'report.pdf',
      unavailableReason:
        'Teams attachment fetch failed (502 Bad Gateway); sending it again may work',
    });
  } finally {
    vi.useRealTimers();
  }
});

test('channel image upload sends base64 through the real authenticated SDK client', async () => {
  const { ConnectorClient } = await import('@microsoft/agents-hosting');
  const { buildTeamsUploadedFileAttachment } = await importAttachmentsModule();
  const filePath = path.join(
    makeTempDir('hybridclaw-teams-wire-'),
    'example.png',
  );
  const bytes = Buffer.from([0, 1, 128, 255]);
  fs.writeFileSync(filePath, bytes);
  const connector = ConnectorClient.createClientWithToken(
    'https://smba.trafficmanager.net/example/',
    'example-token',
  );
  const key = Symbol('connector');
  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Bearer example-token',
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      name: 'example.png',
      type: 'image/png',
      originalBase64: bytes.toString('base64'),
      thumbnailBase64: '',
    });
    return Response.json({ id: 'example-attachment' });
  });
  vi.stubGlobal('fetch', fetchMock);
  const attachment = await buildTeamsUploadedFileAttachment({
    turnContext: {
      activity: {
        conversation: {
          id: 'conversation/with?query',
          conversationType: 'channel',
        },
        serviceUrl: 'https://smba.trafficmanager.net/example/',
      },
      adapter: { ConnectorClientKey: key },
      turnState: new Map([[key, connector]]),
    } as never,
    filePath,
    mimeType: 'image/png',
  });
  expect(String(fetchMock.mock.calls[0][0])).toBe(
    'https://smba.trafficmanager.net/example/v3/conversations/conversation%2Fwith%3Fquery/attachments',
  );
  expect(attachment.contentUrl).toContain('example-attachment');
});

test('the relay credential goes only to attachment links of an activity that came through the relay', async () => {
  // The usual cloud gateway: its own bot credentials and a HybridAI key.
  const { buildTeamsAttachmentContext } = await importAttachmentsModule({
    HYBRIDAI_API_KEY: 'platform-key',
    HYBRIDAI_BASE_URL: 'https://platform.example',
  });
  const requests: Array<{ url: string; authorization: string }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({
        url,
        authorization:
          (init?.headers as Record<string, string> | undefined)
            ?.Authorization ?? '',
      });
      return new Response(Buffer.from([24, 25, 26]), {
        status: 200,
        headers: { 'content-length': '3', 'content-type': 'image/png' },
      });
    }),
  );
  const relay = 'https://platform.example/api/hybridclaw/msteams/app-1/';
  const relayed = `${relay}v3/conversations/a:1chat/attachments/att-1/views/original`;
  const image = (contentUrl: string) => ({
    contentType: 'image/png',
    contentUrl,
    name: 'pasted.png',
  });

  // Straight from Microsoft, a link to the platform is just a link: skipped
  // like any host that is not a Teams media host, and never given the key.
  const direct = await buildTeamsAttachmentContext({
    activity: {
      serviceUrl: 'https://smba.trafficmanager.net/de/tenant-id/',
      attachments: [
        image(relayed),
        image('https://platform.example/v1/models'),
        {
          contentType: 'text/html',
          content: `<img src="${relayed}">`,
        },
      ],
    },
  });
  expect(direct).toEqual([]);
  expect(requests).toEqual([]);

  // Through the relay, its own links are fetched with the key; any other
  // platform address is still just a link.
  const media = await buildTeamsAttachmentContext({
    activity: {
      serviceUrl: relay,
      attachments: [
        image(relayed),
        image('https://platform.example/v1/models'),
        image(`${relay}v3/../../../../v1/models`),
      ],
    },
  });
  trackTempDirFromMediaPath(media[0]?.path);
  expect(media).toHaveLength(1);
  expect(requests).toEqual([
    { url: relayed, authorization: 'Bearer platform-key' },
  ]);
});
