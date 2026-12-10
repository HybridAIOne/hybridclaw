import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { useContainerAgentHarness } from './helpers/container-agent.js';

const runAgent = useContainerAgentHarness();
const lookups = ['european-data', 'austrian-data'].flatMap((skill) => {
  const body = fs.readFileSync(
    new URL(`../skills/${skill}/SKILL.md`, import.meta.url),
    'utf8',
  );
  return [...body.matchAll(/`hybridai__(\w+)`/g)].map(([, name]) => ({
    name,
    annotations: { readOnlyHint: true },
    _meta: { 'hybridai/deferLoading': true },
    inputSchema: {
      type: 'object',
      properties: {
        [name === 'vienna_places' ? 'layer' : 'query']: {
          type: 'string',
          description: `schema-marker-${name}`,
        },
      },
    },
  }));
});

test.each([
  {
    isLocal: false,
    client: undefined,
    operation: 'ted_search',
    args: { query: 'published tenders' },
    question: 'Find published tenders.',
  },
  {
    isLocal: true,
    client: undefined,
    operation: 'vienna_places',
    args: { layer: 'CHRISTBAUMOGD' },
    question: 'Find Vienna tree collection points.',
  },
  {
    isLocal: false,
    client: 'mobile',
    operation: 'at_bathing_water',
    args: { query: 'Alte Donau' },
    question: 'Look up bathing samples for the Alte Donau.',
  },
])(
  'defers public data until $operation is selected (local=$isLocal, client=$client)',
  async ({ isLocal, client, operation, args, question }) => {
    expect(lookups).toHaveLength(8);
    const name = `hybridai__${operation}`;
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
                  name,
                }),
              },
            },
          ],
        },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'run',
              type: 'function',
              function: {
                name: 'tool_catalog',
                arguments: JSON.stringify({
                  action: 'call',
                  name,
                  arguments: args,
                }),
              },
            },
          ],
        },
        { role: 'assistant', content: 'Received the lookup.' },
      ],
      {
        isLocal,
        client,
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
      requestId: 'lookup',
      messages: [{ role: 'user', content: question }],
    });
    expect(next.status).toBe('success');
    expect(requests).toHaveLength(4);
    expect(
      requests[3].messages.find((message) => message.tool_call_id === 'run')
        ?.content,
    ).toContain('pong');
    const result = requests[2].messages.find(
      (message) => message.tool_call_id === 'describe',
    );
    expect(result?.content).toContain(`schema-marker-${operation}`);
    for (const target of lookups) {
      expect(requests[2].tools.map((tool) => tool.function.name)).not.toContain(
        `hybridai__${target.name}`,
      );
      if (target.name !== operation)
        expect(JSON.stringify(requests)).not.toContain(
          `schema-marker-${target.name}`,
        );
    }
  },
);
