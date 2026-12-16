/**
 * The master credential may reconcile the local registry, including hidden ids.
 * The public agent selector and best-effort remote discovery cannot prove deletion.
 */
import type { ServerResponse } from 'node:http';
import { sendJson } from './gateway-http-utils.js';
import { getGatewayAgentRoster } from './gateway-service.js';

export async function getGatewayAdminAgentRoster(includePersonal = false) {
  const { local, remotePeers } = await getGatewayAgentRoster();
  return {
    local: local.map(({ agent, selectable }) => ({
      id: agent.id,
      selectable,
      ...(selectable ? { name: agent.name || null } : {}),
      ...(includePersonal && !selectable && !agent.archived && agent.extends
        ? {
            personalParent: agent.extends,
            name: agent.displayName || agent.name || null,
          }
        : {}),
    })),
    remote: remotePeers.flatMap((peer) =>
      peer.agents.map(({ id, name }) => ({ id, name })),
    ),
  };
}

export async function handleAgentRoster(
  res: ServerResponse,
  url: URL,
  master: boolean,
): Promise<void> {
  if (!master) return sendJson(res, 403, { error: 'Forbidden.' });
  const nonce = url.searchParams.get('nonce');
  if (!nonce || !/^[0-9a-f]{32}$/.test(nonce)) {
    return sendJson(res, 400, { error: 'Expected a 128-bit hex nonce.' });
  }
  const { local, remote } = await getGatewayAdminAgentRoster(
    url.searchParams.get('includePersonal') === '1',
  );
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, {
    nonce,
    complete: true,
    localCount: local.length,
    local,
    remote,
  });
}
