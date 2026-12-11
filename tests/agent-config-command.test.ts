import fs from 'node:fs';
import path from 'node:path';

import { expect, test, vi } from 'vitest';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-agent-config-command-',
  envVars: ['DISCORD_TOKEN'],
});

function bufferToArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}

test('agent config command accepts direct JSON and overwrites markdown files', async () => {
  setupHome();

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { getAgentById } = await import('../src/agents/agent-registry.ts');
  const { getRuntimeConfig, runtimeConfigPath } = await import(
    '../src/config/runtime-config.ts'
  );
  const { agentWorkspaceDir } = await import('../src/infra/ipc.ts');
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleAgentPackageCommand([
    'config',
    JSON.stringify({
      id: 'felix',
      name: 'Felix',
      displayName: 'Felix Support',
      emptyChatHeader: 'Ready to clear the support queue?',
      model: 'gpt-5.4-mini',
      chatbotId: 'bot-felix',
      enableRag: true,
      role: 'Support Lead',
      reports_to: 'main',
      delegates_to: ['main', 'main'],
      peers: ['main'],
      skills: ['memory', 'memory', 'docs'],
      markdown: {
        'IDENTITY.md': '# Felix\n',
        'BOOT.md': '# Boot\n',
      },
    }),
    '--activate',
  ]);

  const workspacePath = agentWorkspaceDir('felix');
  expect(getAgentById('felix')).toMatchObject({
    id: 'felix',
    name: 'Felix',
    displayName: 'Felix Support',
    emptyChatHeader: 'Ready to clear the support queue?',
    model: 'gpt-5.4-mini',
    chatbotId: 'bot-felix',
    enableRag: true,
    role: 'Support Lead',
    reportsTo: 'main',
    delegatesTo: ['main'],
    peers: ['main'],
    skills: ['memory', 'docs'],
  });
  expect(
    fs.readFileSync(path.join(workspacePath, 'IDENTITY.md'), 'utf-8'),
  ).toBe('# Felix\n');
  expect(fs.readFileSync(path.join(workspacePath, 'BOOT.md'), 'utf-8')).toBe(
    '# Boot\n',
  );
  expect(getRuntimeConfig().agents.defaultAgentId).toBe('felix');
  expect(logSpy).toHaveBeenCalledWith('Configured agent felix.');
  expect(logSpy).toHaveBeenCalledWith(
    `Activated agent felix as the default at ${runtimeConfigPath()}.`,
  );

  logSpy.mockClear();
  await handleAgentPackageCommand([
    'config',
    JSON.stringify({ id: 'felix' }),
    '--activate',
  ]);
  expect(logSpy).toHaveBeenCalledWith('Configured agent felix.');
  expect(logSpy).not.toHaveBeenCalledWith(
    expect.stringContaining('Activated agent felix'),
  );

  await handleAgentPackageCommand([
    'config',
    '--json',
    JSON.stringify({
      id: 'felix',
      files: {
        'IDENTITY.md': '# Updated Felix\n',
      },
    }),
  ]);

  expect(getAgentById('felix')?.model).toBe('gpt-5.4-mini');
  expect(
    fs.readFileSync(path.join(workspacePath, 'IDENTITY.md'), 'utf-8'),
  ).toBe('# Updated Felix\n');
});

test('activating an agent keeps Discord and WhatsApp on the agent they answered as', async () => {
  setupHome({ DISCORD_TOKEN: 'discord-bot-token' });

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { WHATSAPP_AUTH_DIR } = await import(
    '../src/channels/whatsapp/auth.ts'
  );
  const { getRuntimeConfig } = await import('../src/config/runtime-config.ts');
  fs.mkdirSync(WHATSAPP_AUTH_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(WHATSAPP_AUTH_DIR, 'creds.json'),
    JSON.stringify({ me: { id: '4915112345678@s.whatsapp.net' } }),
  );
  vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleAgentPackageCommand([
    'config',
    JSON.stringify({ id: 'sales', name: 'Sales' }),
    '--activate',
  ]);

  expect(getRuntimeConfig().agents.defaultAgentId).toBe('sales');
  expect(getRuntimeConfig().agents.channels).toEqual({
    discord: 'main',
    whatsapp: 'main',
  });
});

test('configuring an activated agent again keeps the edit and the default', async () => {
  setupHome();

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { getAgentById } = await import('../src/agents/agent-registry.ts');
  const { getRuntimeConfig } = await import('../src/config/runtime-config.ts');
  vi.spyOn(console, 'log').mockImplementation(() => {});

  for (const id of ['felix', 'sales']) {
    await handleAgentPackageCommand([
      'config',
      JSON.stringify({ id, displayName: id }),
      '--activate',
    ]);
  }
  await handleAgentPackageCommand([
    'config',
    JSON.stringify({ id: 'felix', displayName: 'Felix Support' }),
  ]);
  expect(getRuntimeConfig().agents.defaultAgentId).toBe('sales');

  // A later config change reloads the registry from `agents.list[]`.
  await handleAgentPackageCommand(['activate', 'main']);

  expect(getAgentById('felix')?.displayName).toBe('Felix Support');
  expect(getRuntimeConfig().agents.defaultAgentId).toBe('main');
});

test('agent create registers an existing managed workspace', async () => {
  const homeDir = setupHome();

  const workspacePath = path.join(
    homeDir,
    '.hybridclaw',
    'data',
    'agents',
    'ben',
    'workspace',
  );
  fs.mkdirSync(workspacePath, { recursive: true });
  fs.writeFileSync(path.join(workspacePath, 'IDENTITY.md'), '# Ben\n', 'utf-8');

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { agentWorkspaceDir } = await import('../src/infra/ipc.ts');
  const { getAgentById } = await import('../src/agents/agent-registry.ts');
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleAgentPackageCommand([
    'create',
    'ben',
    '--name',
    'Ben Example',
    '--workspace',
    workspacePath,
  ]);

  expect(getAgentById('ben')).toMatchObject({
    id: 'ben',
    name: 'Ben Example',
  });
  expect(path.resolve(agentWorkspaceDir('ben'))).toBe(workspacePath);
  expect(fs.readFileSync(path.join(workspacePath, 'IDENTITY.md'), 'utf-8')).toBe(
    '# Ben\n',
  );
  expect(logSpy).toHaveBeenCalledWith('Created agent ben.');
  expect(logSpy).toHaveBeenCalledWith(`Workspace: ${workspacePath}`);
});

test('agent config command imports remote image assets into the workspace', async () => {
  setupHome();

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { getAgentById } = await import('../src/agents/agent-registry.ts');
  const { agentWorkspaceDir } = await import('../src/infra/ipc.ts');
  const image = Buffer.from('test-image');
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-type' ? 'image/jpeg' : null,
    },
    arrayBuffer: async () => bufferToArrayBuffer(image),
  }));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleAgentPackageCommand([
    'config',
    JSON.stringify({
      id: 'stephan',
      name: 'Stephan',
      imageAsset: 'https://example.com/team/stephan-noller.jpg?size=512',
    }),
  ]);

  expect(fetchMock).toHaveBeenCalledWith(
    new URL('https://example.com/team/stephan-noller.jpg?size=512'),
  );
  expect(getAgentById('stephan')).toMatchObject({
    id: 'stephan',
    imageAsset: 'assets/stephan-noller.jpg',
  });
  expect(
    fs.readFileSync(
      path.join(agentWorkspaceDir('stephan'), 'assets', 'stephan-noller.jpg'),
    ),
  ).toEqual(image);
});

test('agent config command copies local image assets into the workspace', async () => {
  const homeDir = setupHome();

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { getAgentById } = await import('../src/agents/agent-registry.ts');
  const { agentWorkspaceDir } = await import('../src/infra/ipc.ts');
  const image = Buffer.from('local-image');
  const sourcePath = path.join(homeDir, 'stephan.png');
  fs.writeFileSync(sourcePath, image);
  vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleAgentPackageCommand([
    'config',
    JSON.stringify({
      id: 'stephan',
      name: 'Stephan',
      imageAsset: sourcePath,
    }),
  ]);

  expect(getAgentById('stephan')).toMatchObject({
    id: 'stephan',
    imageAsset: 'assets/stephan.png',
  });
  expect(
    fs.readFileSync(
      path.join(agentWorkspaceDir('stephan'), 'assets', 'stephan.png'),
    ),
  ).toEqual(image);
});

test('agent config command rejects invalid field types without clearing existing values', async () => {
  setupHome();

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { getAgentById } = await import('../src/agents/agent-registry.ts');
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleAgentPackageCommand([
    'config',
    JSON.stringify({
      id: 'felix',
      name: 'Felix',
      enableRag: true,
    }),
  ]);

  await expect(
    handleAgentPackageCommand([
      'config',
      JSON.stringify({
        id: 'felix',
        name: 123,
      }),
    ]),
  ).rejects.toThrow('`name` must be a string or null.');
  expect(getAgentById('felix')).toMatchObject({
    id: 'felix',
    name: 'Felix',
    enableRag: true,
  });

  await expect(
    handleAgentPackageCommand([
      'config',
      JSON.stringify({
        id: 'felix',
        enableRag: 'true',
      }),
    ]),
  ).rejects.toThrow('`enableRag` must be a boolean or null.');
  expect(getAgentById('felix')).toMatchObject({
    id: 'felix',
    name: 'Felix',
    enableRag: true,
  });

  await expect(
    handleAgentPackageCommand([
      'config',
      JSON.stringify({
        id: 'felix',
        delegates_to: 'triage',
      }),
    ]),
  ).rejects.toThrow('`delegatesTo` must be an array of strings or null.');
  expect(getAgentById('felix')).toMatchObject({
    id: 'felix',
    name: 'Felix',
    enableRag: true,
  });

  logSpy.mockRestore();
});

test('agent config command rejects reports_to cycles before persisting', async () => {
  setupHome();

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { getAgentById } = await import('../src/agents/agent-registry.ts');
  vi.spyOn(console, 'log').mockImplementation(() => {});

  await handleAgentPackageCommand([
    'config',
    JSON.stringify({
      id: 'ops',
      reports_to: 'main',
    }),
  ]);

  await handleAgentPackageCommand([
    'config',
    JSON.stringify({
      id: 'design',
      reports_to: 'ops',
    }),
  ]);

  await expect(
    handleAgentPackageCommand([
      'config',
      JSON.stringify({
        id: 'ops',
        reports_to: 'design',
      }),
    ]),
  ).rejects.toThrow(
    'Agent reports_to cycle detected: design -> ops -> design.',
  );

  expect(getAgentById('ops')?.reportsTo).toBe('main');
});

test('agent config command rejects duplicate JSON payload inputs', async () => {
  setupHome();

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );

  await expect(
    handleAgentPackageCommand([
      'config',
      JSON.stringify({ id: 'felix' }),
      '--json',
      JSON.stringify({ id: 'felix' }),
    ]),
  ).rejects.toThrow(
    'Provide agent config JSON only once for `hybridclaw agent config`.',
  );
});

test('agent config command rejects markdown and files together before upserting', async () => {
  setupHome();

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { getAgentById } = await import('../src/agents/agent-registry.ts');

  await expect(
    handleAgentPackageCommand([
      'config',
      JSON.stringify({
        id: 'felix',
        markdown: {
          'IDENTITY.md': '# Felix\n',
        },
        files: {
          'BOOT.md': '# Boot\n',
        },
      }),
    ]),
  ).rejects.toThrow('Provide either `markdown` or `files`, not both.');
  expect(getAgentById('felix')).toBeNull();
});

test('agent config command rejects nested markdown file paths before upserting', async () => {
  setupHome();

  const { handleAgentPackageCommand } = await import(
    '../src/cli/agent-command.ts'
  );
  const { getAgentById } = await import('../src/agents/agent-registry.ts');

  await expect(
    handleAgentPackageCommand([
      'config',
      JSON.stringify({
        id: 'felix',
        markdown: {
          'docs/IDENTITY.md': '# Felix\n',
        },
      }),
    ]),
  ).rejects.toThrow(
    'Unsupported markdown file "docs/IDENTITY.md". Use a top-level .md filename such as IDENTITY.md.',
  );
  expect(getAgentById('felix')).toBeNull();
});

test.each(['pack', 'unpack'])(
  'agent %s is rejected as an unknown subcommand',
  async (subcommand) => {
    setupHome();

    const { handleAgentPackageCommand } = await import(
      '../src/cli/agent-command.ts'
    );
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(handleAgentPackageCommand([subcommand])).rejects.toThrow(
      `Unknown agent subcommand: ${subcommand}.`,
    );
  },
);
