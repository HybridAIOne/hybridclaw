import { expect, test } from 'vitest';
import { buildSystemPromptFromHooks } from '../src/agent/prompt-hooks.js';
import { useContainerAgentHarness } from './helpers/container-agent.js';

const run = useContainerAgentHarness();

test('a lookup and artifact delivery keep the original user request through both tool calls', async () => {
  const prompt = 'Read totals.txt and return a chart in totals.svg.';
  const allowedTools = ['read', 'write'];
  const systemPrompt = buildSystemPromptFromHooks({
    agentId: 'test-agent',
    skills: [],
    allowedTools,
    runtimeInfo: { client: 'mobile', toolStatus: true },
  });
  const reply = '[Totals](totals.svg)';
  const worker = await run(
    async ({ messages }) => {
      const last = messages.at(-1);
      if (last?.role === 'user' && last.content === prompt) {
        return {
          role: 'assistant',
          content: 'Reading the totals.',
          tool_calls: [
            {
              id: 'lookup',
              type: 'function',
              function: {
                name: 'read',
                arguments: JSON.stringify({ path: 'totals.txt' }),
              },
            },
          ],
        };
      }
      if (last?.role === 'tool' && last.tool_call_id === 'lookup') {
        return {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'chart',
              type: 'function',
              function: {
                name: 'write',
                arguments: JSON.stringify({
                  path: 'totals.svg',
                  contents:
                    '<svg xmlns="http://www.w3.org/2000/svg"><rect width="7" height="1"/></svg>',
                }),
              },
            },
          ],
        };
      }
      return {
        role: 'assistant',
        content: last?.tool_call_id === 'chart' ? reply : 'Unexpected message.',
      };
    },
    {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt },
      ],
      allowedTools,
      approvalMode: 'full',
    },
    { 'totals.txt': '7' },
  );
  expect(worker.requests).toHaveLength(3);
  const [first, ...continuations] = worker.requests;
  for (const { messages, tools } of continuations) {
    expect(messages.slice(0, first.messages.length)).toEqual(first.messages);
    expect(messages.filter(({ role }) => role === 'user')).toEqual([
      { role: 'user', content: prompt },
    ]);
    expect(tools).toEqual(first.tools);
  }
  expect(worker.output.result).toBe(reply);
  expect(worker.output.artifacts).toContainEqual(
    expect.objectContaining({ filename: 'totals.svg' }),
  );
});
