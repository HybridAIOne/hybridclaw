import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { useContainerAgentHarness } from './helpers/container-agent.js';

const runAgent = useContainerAgentHarness();
const skill = fs.readFileSync(
  new URL('../skills/european-data/SKILL.md', import.meta.url),
  'utf8',
);
const lookups = [...skill.matchAll(/`hybridai__(\w+)`/g)].map(([, name]) => ({
  name,
  annotations: { readOnlyHint: true },
  _meta: { 'hybridai/deferLoading': true },
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: `schema-marker-${name}` },
    },
  },
}));

test.each([false, true])(
  'unrelated chat keeps European lookup schemas out of the model request (local=%s)',
  async (isLocal) => {
    expect(lookups).toHaveLength(4);
    const { requests, output, followup } = await runAgent(
      [
        { role: 'assistant', content: 'Thank you for the meeting.' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'describe',
              type: 'function',
              function: {
                name: 'tool_catalog',
                arguments: JSON.stringify({
                  action: 'describe',
                  name: 'hybridai__ted_search',
                }),
              },
            },
          ],
        },
        { role: 'assistant', content: 'Ready to search TED.' },
      ],
      {
        isLocal,
        messages: [{ role: 'user', content: 'Draft a thank-you email.' }],
      },
      { 'lookups.json': JSON.stringify(lookups) },
      {
        prepare: async (dir) => ({
          mcpServers: {
            hybridai: {
              transport: 'stdio',
              command: process.execPath,
              toolBehavior: { trustAnnotations: true },
              args: [
                path.resolve('tests/fixtures/logging-mcp-server.mjs'),
                path.join(dir, 'methods'),
                path.join(dir, 'lookups.json'),
              ],
            },
          },
        }),
      },
    );
    expect(output.status).toBe('success');
    expect(requests).toHaveLength(1);
    expect(requests[0].tools.map((tool) => tool.function.name)).toContain(
      'tool_catalog',
    );
    expect(JSON.stringify(requests[0])).not.toContain('schema-marker-');
    const next = await followup({
      requestId: 'tender',
      messages: [{ role: 'user', content: 'Find published tenders.' }],
    });
    expect(next.status).toBe('success');
    expect(requests).toHaveLength(3);
    const result = requests[2].messages.find(
      (message) => message.tool_call_id === 'describe',
    );
    expect(result?.content).toContain('schema-marker-ted_search');
    for (const target of lookups) {
      expect(requests[2].tools.map((tool) => tool.function.name)).not.toContain(
        `hybridai__${target.name}`,
      );
      if (target.name !== 'ted_search')
        expect(JSON.stringify(requests)).not.toContain(
          `schema-marker-${target.name}`,
        );
    }
  },
);
