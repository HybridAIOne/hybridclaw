/**
 * Agent workspace directory names — the one mapping from a workspace name (an
 * agent id or its `workspace` override) to its folder under `<data>/agents/`.
 *
 * The sanitizer is not injective (`sales.eu` and `sales_eu` both become
 * `sales_eu`, and `Sales` and `sales` are one folder on a case-insensitive
 * filesystem), so the registry rejects an agent whose workspace name is new or
 * changed and lands on another workspace name's folder. Agents that name the
 * same workspace on purpose share it; existing folders are never renamed.
 */
import type { AgentConfig } from './agent-types.js';

export function safeWorkspaceName(rawName: string): string {
  return rawName.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function workspaceName(agent: AgentConfig): string {
  return agent.workspace?.trim() || agent.id;
}

/**
 * Throw when an agent in `agents` that is new or renames its workspace
 * (`stored` holds the configs before this write) would share a folder with a
 * different workspace name in `all`. Folders compare case-insensitively, as
 * macOS and Windows do.
 */
export function assertDistinctAgentWorkspaces(
  agents: readonly AgentConfig[],
  stored: ReadonlyMap<string, AgentConfig>,
  all: readonly AgentConfig[],
): void {
  for (const agent of agents) {
    const name = workspaceName(agent);
    const previous = stored.get(agent.id);
    // Existing collisions keep their shared folder (owner call, 2026-12-04:
    // refuse new colliding ids, never rename folders on disk).
    if (previous && workspaceName(previous) === name) continue;
    const folder = safeWorkspaceName(name).toLowerCase();
    const other = all.find(
      (candidate) =>
        candidate.id !== agent.id &&
        workspaceName(candidate) !== name &&
        safeWorkspaceName(workspaceName(candidate)).toLowerCase() === folder,
    );
    if (other) {
      throw new Error(
        `Agent "${agent.id}" would share the workspace folder of agent "${other.id}". Choose an id that differs in more than letter case or characters other than letters, digits, "_" and "-".`,
      );
    }
  }
}
