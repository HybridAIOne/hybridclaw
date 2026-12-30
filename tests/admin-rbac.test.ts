import { describe, expect, test } from 'vitest';
import {
  ADMIN_RBAC_ACTIONS,
  ADMIN_RBAC_ROLE_ACTIONS,
  ADMIN_RBAC_ROLE_BUNDLES,
  adminActionClaimList,
  collectAdminActionClaims,
  collectAdminRoleClaims,
  isAdminActionAllowed,
  isAdminActionClaimed,
  readAgentScopeClaim,
  resolveAdminRbacAction,
  runtimeRouteAllowsReadOnly,
} from '../src/security/admin-rbac.js';

test.each([
  ['/api/message/action', false],
  ['/api/secret/inject', false],
  ['/api/scheduler/task', false],
  ['/api/plugin/tool', false],
  ['/api/http/request', true],
  ['/api/cost-estimate', true],
] as const)('read-only mode gates agent callbacks to %s', (route, allowed) => {
  expect(resolveAdminRbacAction(route, 'POST')).toBe('agent.runtime');
  expect(runtimeRouteAllowsReadOnly(route)).toBe(allowed);
});

describe('admin RBAC role bundles', () => {
  test('keeps every role action inside the admin action catalog', () => {
    const actionCatalog = new Set<string>(ADMIN_RBAC_ACTIONS);

    for (const actions of Object.values(ADMIN_RBAC_ROLE_ACTIONS)) {
      for (const action of actions) {
        expect(actionCatalog.has(action)).toBe(true);
      }
    }
  });

  test('keeps legacy bearer-token requests fully authorized without session claims', () => {
    expect(isAdminActionAllowed(null, 'admin.config.write')).toBe(true);
  });

  test('keeps unscoped HybridAI session claims fully authorized', () => {
    const payload = {
      sub: 'user-1',
      sessionId: 'admin-session-1',
    };

    expect(collectAdminActionClaims(payload)).toBeNull();
    expect(isAdminActionAllowed(payload, 'admin.skills.read')).toBe(true);
    expect(isAdminActionAllowed(payload, 'admin.gateway.shutdown')).toBe(true);
  });

  test('expands config manager role claims into route actions', () => {
    const payload = { role: 'admin.config_manager' };
    const claims = collectAdminActionClaims(payload);

    expect(claims?.has('admin.tunnel.write')).toBe(true);
    expect(claims?.has('admin.config.reload')).toBe(true);
    expect(isAdminActionAllowed(payload, 'admin.config.reload')).toBe(true);
    expect(isAdminActionAllowed(payload, 'secret.overwrite')).toBe(false);
  });

  test('grants API token management only to security and full roles', () => {
    expect(
      isAdminActionAllowed(
        { role: 'admin.security_manager' },
        'admin.tokens.create',
      ),
    ).toBe(true);
    expect(
      isAdminActionAllowed({ role: 'admin.viewer' }, 'admin.tokens.read'),
    ).toBe(false);
    expect(isAdminActionAllowed({ role: 'admin.full' }, 'openai.api')).toBe(
      true,
    );
  });

  test('combines roles arrays with explicit action claims', () => {
    const payload = {
      roles: ['admin.security_manager', 'admin.terminal_operator'],
      actions: ['admin.gateway.restart'],
    };

    expect(isAdminActionAllowed(payload, 'secret.list_metadata')).toBe(true);
    expect(isAdminActionAllowed(payload, 'admin.terminal.stream')).toBe(true);
    expect(isAdminActionAllowed(payload, 'admin.gateway.restart')).toBe(true);
    expect(isAdminActionAllowed(payload, 'admin.gateway.shutdown')).toBe(false);
  });

  test('ignores unknown role names instead of broadening access', () => {
    const payload = { roles: 'admin.viewer admin.unknown' };

    expect(collectAdminRoleClaims(payload)).toEqual(
      new Set(['admin.viewer', 'admin.unknown']),
    );
    expect(isAdminActionAllowed(payload, 'admin.overview.read')).toBe(true);
    expect(isAdminActionAllowed(payload, 'admin.config.reload')).toBe(false);
  });

  test('expands auditor role claims into read-only actions', () => {
    const payload = { roles: ['admin:auditor'] };

    expect(collectAdminRoleClaims(payload)).toEqual(new Set(['admin:auditor']));
    expect(isAdminActionAllowed(payload, 'admin.audit.read')).toBe(true);
    expect(isAdminActionAllowed(payload, 'admin.config.write')).toBe(false);
  });

  test('expands owner role claims into the full action catalog', () => {
    const payload = { role: 'admin:owner' };

    expect(isAdminActionAllowed(payload, 'secret.overwrite')).toBe(true);
    expect(isAdminActionAllowed(payload, 'admin.gateway.restart')).toBe(true);
  });

  test('combines explicit actions, scope strings, and role bundles', () => {
    const claims = collectAdminActionClaims({
      actions: 'admin.overview.read',
      scope: 'admin.config:*',
      roles: 'admin:secret-manager',
    });

    expect(claims?.has('admin.overview.read')).toBe(true);
    expect(claims?.has('admin.config:*')).toBe(true);
    expect(claims?.has('secret.unset')).toBe(true);
    expect(
      isAdminActionAllowed(
        { roles: 'admin:secret-manager' },
        'secret.overwrite',
      ),
    ).toBe(true);
    expect(
      isAdminActionAllowed(
        { roles: 'admin:secret-manager' },
        'admin.config.write',
      ),
    ).toBe(false);
  });

  test('publishes stable ISO role bundle names for access reviews', () => {
    expect(Object.keys(ADMIN_RBAC_ROLE_BUNDLES).sort()).toEqual([
      'admin:auditor',
      'admin:operator',
      'admin:owner',
      'admin:secret-manager',
    ]);
  });

  test('maps admin tunnel routes to scoped tunnel actions', () => {
    expect(resolveAdminRbacAction('/api/admin/tunnel', 'GET')).toBe(
      'admin.tunnel.read',
    );
    expect(resolveAdminRbacAction('/api/admin/tunnel', 'PUT')).toBe(
      'admin.tunnel.write',
    );
    expect(resolveAdminRbacAction('/api/admin/tunnel/reconnect', 'POST')).toBe(
      'admin.tunnel.reconnect',
    );
    expect(resolveAdminRbacAction('/api/admin/tunnel/stop', 'POST')).toBe(
      'admin.tunnel.stop',
    );
    expect(resolveAdminRbacAction('/api/admin/a2a/local-mode', 'PUT')).toBe(
      'admin.a2a.write',
    );
    expect(resolveAdminRbacAction('/api/admin/a2a/e2ee-required', 'PUT')).toBe(
      'admin.a2a.write',
    );
  });

  test('maps connector routes to read and secret mutation actions', () => {
    expect(resolveAdminRbacAction('/api/admin/connectors', 'GET')).toBe(
      'admin.connectors.read',
    );
    expect(
      resolveAdminRbacAction('/api/admin/connectors/hybridai/key', 'PUT'),
    ).toBe('secret.overwrite');
    expect(
      resolveAdminRbacAction('/api/admin/connectors/oauth/start', 'POST'),
    ).toBe('secret.overwrite');
    expect(resolveAdminRbacAction('/api/admin/connectors/test', 'POST')).toBe(
      'admin.connectors.read',
    );
    expect(resolveAdminRbacAction('/api/admin/connectors/logout', 'POST')).toBe(
      'secret.unset',
    );
  });

  test('maps MCP OAuth and A2A outbox status routes to scoped actions', () => {
    expect(resolveAdminRbacAction('/api/admin/mcp/oauth/status', 'GET')).toBe(
      'admin.mcp.read',
    );
    expect(resolveAdminRbacAction('/api/admin/mcp/oauth/start', 'POST')).toBe(
      'admin.mcp.write',
    );
    expect(resolveAdminRbacAction('/api/admin/mcp/oauth/logout', 'POST')).toBe(
      'admin.mcp.write',
    );
    expect(
      resolveAdminRbacAction('/api/admin/mcp/oauth/start', 'GET'),
    ).toBeNull();
    expect(resolveAdminRbacAction('/api/admin/a2a/outbox/status', 'GET')).toBe(
      'admin.a2a.read',
    );
  });

  test('maps API token and scoped API routes', () => {
    expect(resolveAdminRbacAction('/api/admin/tokens', 'GET')).toBe(
      'admin.tokens.read',
    );
    expect(resolveAdminRbacAction('/api/admin/tokens', 'POST')).toBe(
      'admin.tokens.create',
    );
    expect(
      resolveAdminRbacAction('/api/admin/tokens/abc123abc123', 'DELETE'),
    ).toBe('admin.tokens.revoke');
    expect(resolveAdminRbacAction('/v1/models', 'GET')).toBe('openai.api');
    expect(resolveAdminRbacAction('/api/chat', 'POST')).toBe('chat.send');
    expect(resolveAdminRbacAction('/api/chat/steer', 'POST')).toBe('chat.send');
    expect(resolveAdminRbacAction('/api/chat/steer', 'GET')).toBeNull();
    expect(resolveAdminRbacAction('/api/mcp-apps/request', 'POST')).toBe(
      'chat.send',
    );
    expect(resolveAdminRbacAction('/api/mcp-apps/request', 'GET')).toBeNull();
    expect(resolveAdminRbacAction('/api/chat/rejoin', 'POST')).toBe(
      'chat.send',
    );
    expect(resolveAdminRbacAction('/api/media/upload', 'POST')).toBe(
      'chat.send',
    );
    // Transcription and speech spend provider calls; they stay closed.
    expect(resolveAdminRbacAction('/api/media/transcribe', 'POST')).toBeNull();
    expect(resolveAdminRbacAction('/api/media/speech', 'POST')).toBeNull();
    expect(resolveAdminRbacAction('/api/history', 'GET')).toBe('chat.history');
    expect(resolveAdminRbacAction('/api/chat/voice/token', 'POST')).toBe(
      'voice.session',
    );
    expect(resolveAdminRbacAction('/api/chat/voice/token', 'GET')).toBeNull();
    expect(
      resolveAdminRbacAction('/api/chat/voice/calls/abc/decline', 'POST'),
    ).toBe('voice.session');
    expect(
      resolveAdminRbacAction('/api/chat/voice/calls/abc/decline', 'GET'),
    ).toBeNull();
    expect(resolveAdminRbacAction('/api/sign-ins', 'GET')).toBe(
      'sign_ins.manage',
    );
    expect(resolveAdminRbacAction('/api/sign-ins', 'POST')).toBe(
      'sign_ins.manage',
    );
    expect(resolveAdminRbacAction('/api/sign-ins/hybridai.one', 'DELETE')).toBe(
      'sign_ins.manage',
    );
    expect(
      resolveAdminRbacAction('/api/sign-ins/hybridai.one', 'GET'),
    ).toBeNull();
    // The agent's lookup is a runtime route, not a sign-in management one.
    expect(resolveAdminRbacAction('/api/browser/sign-in', 'POST')).toBe(
      'agent.runtime',
    );
    // Unmapped on purpose: scoped API tokens must not read chat history and
    // spend model calls through the ideas page.
    expect(resolveAdminRbacAction('/api/chat/ideas', 'GET')).toBeNull();
    expect(resolveAdminRbacAction('/api/command', 'POST')).toBe('chat.send');
    expect(resolveAdminRbacAction('/api/status', 'GET')).toBe('status.read');
    expect(resolveAdminRbacAction('/api/agents', 'GET')).toBe('agents.read');
    expect(resolveAdminRbacAction('/api/apps', 'GET')).toBe('apps.read');
    expect(resolveAdminRbacAction('/api/apps/app-1', 'GET')).toBe('apps.read');
    expect(resolveAdminRbacAction('/api/apps/app-1', 'PATCH')).toBe(
      'apps.write',
    );
    expect(resolveAdminRbacAction('/api/apps/app-1/publications', 'POST')).toBe(
      'apps.write',
    );
    expect(
      resolveAdminRbacAction('/api/apps/app-1/publications/pub-1', 'DELETE'),
    ).toBe('apps.write');
    expect(resolveAdminRbacAction('/api/apps/app-1/view', 'GET')).toBe(
      'apps.view',
    );
    expect(resolveAdminRbacAction('/api/apps/app-1/bridge/tool', 'POST')).toBe(
      'apps.bridge',
    );
    expect(
      resolveAdminRbacAction('/api/apps/app-1/teams-manifest', 'GET'),
    ).toBe('apps.read');
    expect(resolveAdminRbacAction('/api/admin/msteams/users', 'GET')).toBe(
      'admin.channels.read',
    );
    expect(resolveAdminRbacAction('/api/admin/msteams/users', 'PUT')).toBe(
      'admin.channels.write',
    );
    expect(
      resolveAdminRbacAction('/api/admin/msteams/users', 'DELETE'),
    ).toBeNull();
    expect(
      resolveAdminRbacAction('/api/admin/msteams/users/personal-agent', 'POST'),
    ).toBe('admin.agents.write');
    expect(
      resolveAdminRbacAction('/api/admin/msteams/users/personal-agent', 'GET'),
    ).toBeNull();
    expect(resolveAdminRbacAction('/api/admin/msteams/tab-status', 'GET')).toBe(
      'admin.config.read',
    );
    expect(
      resolveAdminRbacAction('/api/admin/msteams/tab-manifest', 'GET'),
    ).toBe('admin.config.read');
    expect(resolveAdminRbacAction('/api/apps/app-1', 'DELETE')).toBe(
      'apps.delete',
    );
  });
});

test('local model installation requires its own management permission', () => {
  expect(resolveAdminRbacAction('/api/admin/local-models', 'GET')).toBe(
    'admin.models.read',
  );
  expect(resolveAdminRbacAction('/api/admin/local-models', 'POST')).toBe(
    'admin.local_models.manage',
  );
  expect(
    isAdminActionAllowed({ role: 'admin.viewer' }, 'admin.local_models.manage'),
  ).toBe(false);
  expect(
    isAdminActionAllowed(
      { actions: ['admin.models.write'] },
      'admin.local_models.manage',
    ),
  ).toBe(false);
  expect(
    isAdminActionAllowed({ role: 'admin.full' }, 'admin.local_models.manage'),
  ).toBe(true);
});

test('commands carry the claims of a scoped caller and nothing for an unscoped one', () => {
  expect(adminActionClaimList(null)).toBeUndefined();
  expect(adminActionClaimList({ sub: 'owner' })).toBeUndefined();
  expect(adminActionClaimList({ actions: ['chat.send'] })).toEqual([
    'chat.send',
  ]);
  expect(isAdminActionClaimed(undefined, 'secret.overwrite')).toBe(true);
  expect(isAdminActionClaimed(['chat.send'], 'secret.list_metadata')).toBe(
    false,
  );
  expect(
    isAdminActionClaimed(
      adminActionClaimList({ role: 'admin:secret-manager' }),
      'secret.overwrite',
    ),
  ).toBe(true);
  expect(isAdminActionClaimed(['*'], 'admin.config.write')).toBe(true);
});

// The browser-pool admin routes moved into the managed-cloud plugin's
// `/browser-pool doctor` (#1801); tokens minted before keep working.
describe('removed browser-pool admin actions', () => {
  test.each([
    ['/api/admin/browser-pool/health', 'GET'],
    ['/api/admin/browser-pool/start', 'POST'],
  ])('%s %s maps to no admin action', (pathname, method) => {
    expect(resolveAdminRbacAction(pathname, method)).toBeNull();
  });

  test('a token that still claims them keeps its other actions', () => {
    const payload = {
      actions: [
        'admin.browser_pool.read',
        'admin.browser_pool.start',
        'admin.config.read',
      ],
    };

    expect(isAdminActionAllowed(payload, 'admin.config.read')).toBe(true);
    expect(isAdminActionAllowed(payload, 'admin.config.write')).toBe(false);
  });
});

test.each([
  ['/api/admin/channels', 'GET', 'admin.channels.read'],
  ['/api/admin/channels', 'PUT', null],
  ['/api/admin/channels', 'DELETE', null],
  ['/api/admin/fleet-topology', 'GET', 'admin.fleet.read'],
  ['/api/admin/fleet-topology', 'POST', null],
  ['/api/admin/fleet-topology', 'PUT', null],
  ['/api/admin/fleet-topology', 'DELETE', null],
])('read-only admin route %s %s maps to %s', (pathname, method, action) => {
  expect(resolveAdminRbacAction(pathname, method)).toBe(action);
});

test('stored claims naming retired actions grant nothing', () => {
  const payload = {
    actions: [
      'admin.channels.delete',
      'admin.fleet.write',
      'admin.fleet.delete',
    ],
  };
  expect(isAdminActionAllowed(payload, 'admin.channels.read')).toBe(false);
  expect(isAdminActionAllowed(payload, 'admin.fleet.read')).toBe(false);
});

test('agent scope claims fail closed when any entry is malformed', () => {
  expect(readAgentScopeClaim({ actions: ['chat.send'] })).toBeNull();
  expect(readAgentScopeClaim({ agentIds: [' helper '] })).toEqual(['helper']);
  expect(readAgentScopeClaim({ agentIds: 'helper' })).toEqual([]);
  expect(readAgentScopeClaim({ agentIds: ['helper', 123] })).toEqual([]);
  expect(readAgentScopeClaim({ agentIds: ['helper', ' '] })).toEqual([]);
});
