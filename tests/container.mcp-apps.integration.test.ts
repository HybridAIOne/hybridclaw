import { expect, test } from 'vitest';

import { useContainerAgentHarness } from './helpers/container-agent.js';
import { startMcpAppServer } from './helpers/mcp-app-server.js';

const runContainerAgent = useContainerAgentHarness();

async function askForForecast(mcpApps: boolean | undefined) {
  const server = await startMcpAppServer();
  try {
    const run = await runContainerAgent(
      [
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_forecast',
              type: 'function',
              function: {
                name: 'weather__show_forecast',
                arguments: JSON.stringify({ city: 'Berlin' }),
              },
            },
          ],
        },
        { role: 'assistant', content: 'It is 12 °C in Berlin.' },
      ],
      {
        approvalMode: 'full',
        messages: [{ role: 'user', content: 'How warm is it in Berlin?' }],
        mcpServers: { weather: { transport: 'http', url: server.url } },
        mcpApps,
      },
      {},
      { timeoutMs: 20_000 },
    );
    return run.output;
  } finally {
    await server.close();
  }
}

test('a turn of a client that draws views replies with the call as an app artifact', {
  timeout: 60_000,
}, async () => {
  const shown = await askForForecast(true);
  const plain = await askForForecast(undefined);

  expect(shown.result).toBe('It is 12 °C in Berlin.');
  expect(shown.artifacts).toEqual([
    {
      path: expect.stringMatching(/mcp-apps\/show-forecast-[a-f0-9]{8}\.json$/),
      filename: 'show-forecast.json',
      mimeType: 'application/vnd.hybridai.mcp-app+json',
    },
  ]);
  expect(plain.result).toBe('It is 12 °C in Berlin.');
  expect(plain.artifacts ?? []).toEqual([]);
});
