import { expect, test, vi } from 'vitest';

import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-gateway-compact-command-',
  cleanup: () => vi.doUnmock('../src/session/session-maintenance.js'),
});

test('compact answers with the error of a compaction that rejects', async () => {
  setupHome();
  vi.doMock(
    '../src/session/session-maintenance.js',
    async (importOriginal) => ({
      ...(await importOriginal<
        typeof import('../src/session/session-maintenance.js')
      >()),
      compactSessionNow: vi.fn(async () => {
        throw new Error('Provider API error 502');
      }),
    }),
  );

  const { initDatabase } = await import('../src/memory/db.ts');
  const { handleGatewayCommand } = await import(
    '../src/gateway/gateway-service.ts'
  );
  initDatabase({ quiet: true });

  await expect(
    handleGatewayCommand({
      sessionId: 'session-compact-rejects',
      guildId: null,
      channelId: 'web',
      args: ['compact'],
    }),
  ).resolves.toMatchObject({
    kind: 'error',
    title: 'Compaction Failed',
    text: 'Provider API error 502',
  });
});
