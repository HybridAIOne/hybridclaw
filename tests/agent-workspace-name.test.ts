import { expect, test, vi } from 'vitest';
import type { AgentConfig } from '../src/agents/agent-types.ts';
import {
  assertDistinctAgentWorkspaces,
  safeWorkspaceName,
} from '../src/agents/agent-workspace-name.ts';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const makeTempHome = useTempDir('hybridclaw-agent-workspace-');
useCleanMocks({
  restoreAllMocks: true,
  unstubAllEnvs: true,
  resetModules: true,
  cleanup: async () => {
    const { resetAgentRegistryForTesting } = await import(
      '../src/agents/agent-registry.ts'
    );
    resetAgentRegistryForTesting();
  },
});

const COLLIDING = [
  ['sales.eu', 'sales_eu'],
  ['ops@x', 'ops_x'],
  ['team a', 'team_a'],
  ['é', '_'],
  ['Sales', 'sales'],
] as const;

function check(
  agent: AgentConfig,
  existing: AgentConfig[],
  stored: AgentConfig[] = existing,
): void {
  assertDistinctAgentWorkspaces(
    [agent],
    new Map(stored.map((entry) => [entry.id, entry] as const)),
    [...existing, agent],
  );
}

test.each(COLLIDING)(
  'a new agent %j is refused next to %j',
  (first, second) => {
    expect(() => check({ id: second }, [{ id: first }])).toThrow(
      'would share the workspace folder',
    );
    expect(() => check({ id: first }, [{ id: second }])).toThrow(
      'would share the workspace folder',
    );
  },
);

test.each([
  ['distinct folders', { id: 'sales-eu' }, [{ id: 'sales_eu' }]],
  ['re-saving the same agent', { id: 'sales.eu' }, [{ id: 'sales.eu' }]],
  [
    'an explicit shared workspace',
    { id: 'helper', workspace: 'sales' },
    [{ id: 'sales' }],
  ],
] as const)('%s is accepted', (_name, agent, existing) => {
  expect(() => check(agent, [...existing])).not.toThrow();
});

test('a stored collision keeps working; only a new or renamed workspace is checked', () => {
  const existing = [{ id: 'sales.eu' }, { id: 'sales_eu' }];
  expect(() =>
    check({ id: 'sales_eu', name: 'Renamed display name' }, existing),
  ).not.toThrow();
  expect(() =>
    check({ id: 'sales_eu', workspace: 'Sales.EU' }, existing),
  ).toThrow('would share the workspace folder');
});

test('a workspace override is checked like an id', () => {
  expect(() =>
    check({ id: 'helper', workspace: 'ops@x' }, [{ id: 'ops_x' }]),
  ).toThrow('would share the workspace folder');
});

test('the folder name is filesystem-safe but not the collision key', () => {
  expect(safeWorkspaceName('sales.eu')).toBe('sales_eu');
  expect(safeWorkspaceName('../x')).toBe('___x');
});

async function freshRegistry() {
  vi.stubEnv('HOME', makeTempHome());
  vi.resetModules();
  const { initDatabase } = await import('../src/memory/db.ts');
  initDatabase({ quiet: true });
  return import('../src/agents/agent-registry.ts');
}

test('the registry refuses a colliding new agent and stores nothing', async () => {
  const registry = await freshRegistry();
  registry.initAgentRegistry({ list: [{ id: 'main' }] });
  registry.upsertRegisteredAgent({ id: 'sales.eu' });
  expect(() => registry.upsertRegisteredAgent({ id: 'sales_eu' })).toThrow(
    'would share the workspace folder of agent "sales.eu"',
  );
  expect(registry.getAgentById('sales_eu')).toBeNull();

  const { agentWorkspaceDir } = await import('../src/infra/ipc.ts');
  registry.upsertRegisteredAgent({ id: 'sales-eu' });
  expect(agentWorkspaceDir('sales-eu')).not.toBe(agentWorkspaceDir('sales.eu'));
});

test('config sync refuses colliding new agents', async () => {
  const registry = await freshRegistry();
  expect(() =>
    registry.initAgentRegistry({
      list: [{ id: 'main' }, { id: 'ops@x' }, { id: 'ops_x' }],
    }),
  ).toThrow('would share the workspace folder');
});
