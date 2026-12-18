/**
 * `memory_write` plugin hooks, fed with what the memory tool itself returns:
 * the plugin manager has to find the written file in that result when the
 * call names none.
 */
import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';
import type { RuntimeConfig } from '../src/config/runtime-config.js';
import { appendWithMemoryTool } from './helpers/memory-tool-append.js';
import { useTempDir } from './test-utils.ts';

const makeTempDir = useTempDir();

function loadRuntimeConfig(): RuntimeConfig {
  return JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'config.example.json'), 'utf-8'),
  ) as RuntimeConfig;
}

function writeMemoryWriteHookPlugin(rootDir: string): void {
  const pluginDir = path.join(
    rootDir,
    '.hybridclaw',
    'plugins',
    'memory-write-plugin',
  );
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(
    path.join(pluginDir, 'hybridclaw.plugin.yaml'),
    [
      'id: memory-write-plugin',
      'name: Memory Write Plugin',
      'kind: tool',
      '',
    ].join('\n'),
    'utf-8',
  );
  fs.writeFileSync(
    path.join(pluginDir, 'index.ts'),
    [
      'const events = [];',
      'export default {',
      "  id: 'memory-write-plugin',",
      '  register(api) {',
      "    api.on('memory_write', (context) => {",
      '      events.push(context);',
      '    });',
      '    api.registerCommand({',
      "      name: 'memory_events',",
      "      description: 'Show memory write events',",
      '      handler() {',
      '        return JSON.stringify(events);',
      '      },',
      '    });',
      '  },',
      '};',
      '',
    ].join('\n'),
    'utf-8',
  );
}

test('plugin manager emits memory_write hooks for successful native memory writes', async () => {
  const homeDir = makeTempDir('hybridclaw-plugin-home-');
  const cwd = makeTempDir('hybridclaw-plugin-project-');
  writeMemoryWriteHookPlugin(cwd);

  const config = loadRuntimeConfig();
  config.plugins.list = [];

  const { PluginManager } = await import('../src/plugins/plugin-manager.js');
  const manager = new PluginManager({
    homeDir,
    cwd,
    getRuntimeConfig: () => config,
  });

  await manager.ensureInitialized();
  const content = 'Remember Clerk reduced auth integration time.';
  // The call names no file, so only the tool's result says which note it wrote.
  const append = {
    ...(await appendWithMemoryTool(
      makeTempDir('hybridclaw-plugin-workspace-'),
      'memory/2026-04-08.md',
      content,
    )),
    arguments: JSON.stringify({ action: 'append', content }),
  };
  await manager.notifyMemoryWrites({
    sessionId: 'session-1',
    agentId: 'main',
    channelId: 'web',
    toolExecutions: [
      append,
      {
        name: 'memory',
        arguments: '{"action":"search","query":"Clerk"}',
        result: 'memory/2026-04-08.md:1: Clerk',
        durationMs: 1,
      },
      {
        name: 'memory',
        arguments:
          '{"action":"write","file_path":"memory/2026-04-08.md","content":"ignored"}',
        result: 'Error: write failed',
        durationMs: 1,
        isError: true,
      },
      {
        name: 'bash',
        arguments: '{"command":"pwd"}',
        result: '/workspace',
        durationMs: 1,
      },
    ],
  });

  const command = manager.findCommand('memory_events');
  expect(command).toBeDefined();
  const rawEvents = await Promise.resolve(
    command?.handler([], {
      sessionId: 'session-1',
      channelId: 'web',
    }),
  );
  expect(JSON.parse(String(rawEvents))).toEqual([
    expect.objectContaining({
      sessionId: 'session-1',
      agentId: 'main',
      channelId: 'web',
      action: 'append',
      memoryFilePath: 'memory/2026-04-08.md',
      content,
      result: append.result,
    }),
  ]);
});
