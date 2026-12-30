/**
 * `memory_write` plugin hooks, fed with what the memory tool itself returns:
 * the plugin manager has to find the written file in that result when the
 * call names none.
 */
import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';
import type { RuntimeConfig } from '../src/config/runtime-config.js';
import { writeWithMemoryTool } from './helpers/memory-tool-append.js';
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

const NOTE = 'memory/2026-04-08.md';
const CONTENT = 'Remember Clerk reduced auth integration time.';

// One row per way a write names its note: the call's arguments and what the hook adds.
test.each<{
  names: string;
  args: Record<string, unknown> & { action: string };
  fields: object;
}>([
  {
    names: 'no file',
    args: { action: 'append', content: CONTENT },
    fields: { content: CONTENT },
  },
  {
    names: 'no file',
    args: { action: 'write', content: CONTENT, confirm_overwrite: true },
    fields: { content: CONTENT },
  },
  {
    names: 'no file',
    args: { action: 'replace', old_text: 'Earlier note.', new_text: CONTENT },
    fields: { oldText: 'Earlier note.', newText: CONTENT },
  },
  {
    names: 'no file',
    args: { action: 'remove', old_text: 'Earlier note.' },
    fields: { oldText: 'Earlier note.' },
  },
  {
    names: 'a daily target and date',
    args: {
      action: 'append',
      content: CONTENT,
      target: 'daily',
      date: '2026-04-08',
    },
    fields: { content: CONTENT },
  },
  {
    names: 'a file path',
    args: { action: 'append', content: CONTENT, file_path: NOTE },
    fields: { content: CONTENT },
  },
])(
  'plugin manager emits a memory_write hook for a native memory $args.action that names $names',
  async ({ args, fields }) => {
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
    const workspace = makeTempDir('hybridclaw-plugin-workspace-');
    fs.mkdirSync(path.join(workspace, 'memory'));
    fs.writeFileSync(path.join(workspace, NOTE), 'Earlier note.\n');
    const written = await writeWithMemoryTool(workspace, {
      ...args,
      file_path: NOTE,
    });
    expect(written.isError).toBe(false);
    await manager.notifyMemoryWrites({
      sessionId: 'session-1',
      agentId: 'main',
      channelId: 'web',
      toolExecutions: [
        // Where the call names no file, only the tool's result says which note it wrote.
        { ...written, arguments: JSON.stringify(args) },
        {
          ...written,
          arguments: JSON.stringify({ action: args.action }),
          result: `${written.result}\nUnexpected output`,
        },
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
        action: args.action,
        memoryFilePath: NOTE,
        ...fields,
        result: written.result,
      }),
    ]);
  },
);
