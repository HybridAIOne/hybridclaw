/**
 * Admin routes require named capabilities from this catalog; role expansion
 * never authenticates a request. HTTP authentication and local-host restrictions
 * remain the gateway's responsibility, outside these authorization mappings.
 * The gateway denies an `/api` route left unmapped here to every scoped caller
 * (API token or session with claims) without a `*` claim, so each new core
 * route needs an entry. Plugin
 * admin routes are mapped by their registration instead, and may only name
 * an action from this catalog; a plugin that needs its own actions adds them
 * to `PLUGIN_ADMIN_RBAC_ACTIONS` in core.
 */
import { SHELL_RUNTIME_ENV_PATH } from '@hybridclaw/shared/shell-runtime-env';
import { RELATIONSHIP_MEMORY_PATH } from '../types/relationship-memory.js';

export const NOTES_PATH = '/api/notes';
/** A view in a reply asks its MCP server; see `gateway/mcp-app-routes.ts`. */
export const MCP_APP_REQUEST_PATH = '/api/mcp-apps/request';
/** The empty sandboxed page a web client loads a view into; needs no sign-in. */
export const MCP_APP_FRAME_PATH = '/api/mcp-apps/frame';
export const NOTES_RUNTIME_PATH = '/api/notes/runtime';

export const SYSTEM_FILES_PATH = '/api/system/files';

export const DATA_CONTROLS_PATH = '/api/data-controls';
export const SIGN_IN_ONCE_PATH = '/api/sign-ins/once';

export const ADMIN_SECRET_RBAC_ACTIONS = [
  'secret.list_metadata',
  'secret.overwrite',
  'secret.unset',
] as const;

export const ADMIN_TOKEN_RBAC_ACTIONS = [
  'admin.tokens.read',
  'admin.tokens.create',
  'admin.tokens.revoke',
] as const;

// Actions of plugin admin routes, `admin.<plugin-id>.<verb>`. (#1893 review,
// 2026-10-08): they stay in this catalog so scoped tokens and roles can name
// them while the plugin is not loaded; letting manifests declare their own
// actions is deferred to an owner call.
export const PLUGIN_ADMIN_RBAC_ACTIONS = [
  'admin.distill.read',
  'admin.distill.write',
  'admin.distill.delete',
  'admin.enterprise-transactions.approve',
  'admin.enterprise-transactions.review',
] as const;

const PLUGIN_ADMIN_NAMESPACES = new Set(
  PLUGIN_ADMIN_RBAC_ACTIONS.map((action) => action.split('.')[1]),
);

/** True for `/api/admin/<plugin-id>[/...]` of a plugin with catalog actions. */
export function isPluginAdminNamespacePath(pathname: string): boolean {
  const namespace = /^\/api\/admin\/([^/]+)(?:\/|$)/.exec(pathname)?.[1];
  return namespace !== undefined && PLUGIN_ADMIN_NAMESPACES.has(namespace);
}

export const ADMIN_RBAC_ACTIONS = [
  ...ADMIN_SECRET_RBAC_ACTIONS,
  ...ADMIN_TOKEN_RBAC_ACTIONS,
  'openai.api',
  'agent.runtime',
  'chat.send',
  'chat.history',
  'artifacts.read',
  'notes.read',
  'notes.write',
  'system_files.read',
  'system_files.write',
  'data_controls.read',
  'data_controls.write',
  'voice.session',
  'sign_ins.manage',
  'browser.control',
  'status.read',
  'agents.read',
  'apps.read',
  'apps.write',
  'apps.view',
  'apps.bridge',
  'apps.delete',
  'admin.overview.read',
  'admin.tunnel.read',
  'admin.tunnel.write',
  'admin.tunnel.reconnect',
  'admin.tunnel.stop',
  'admin.statistics.read',
  'admin.logs.read',
  'admin.team.read',
  'admin.team.write',
  'admin.agents.read',
  'admin.agents.write',
  'admin.agents.delete',
  'admin.hybridai.bots.read',
  'admin.agent_scoreboard.read',
  'admin.models.read',
  'admin.models.write',
  // 2026-09-10, console setup security choice: native installation requires
  // its own capability; provider editors are not granted host execution.
  'admin.local_models.manage',
  'admin.sessions.read',
  'admin.sessions.delete',
  'admin.email.read',
  'admin.email.delete',
  'admin.scheduler.read',
  'admin.scheduler.write',
  'admin.scheduler.delete',
  'admin.channels.read',
  'admin.channels.write',
  'admin.connectors.read',
  'admin.mcp.read',
  'admin.mcp.write',
  'admin.mcp.delete',
  'admin.config.read',
  'admin.config.write',
  'admin.config.reload',
  'admin.webhook_targets.write',
  'admin.a2a.read',
  'admin.a2a.write',
  'admin.a2a.delete',
  'admin.fleet.read',
  'admin.signal.read',
  'admin.signal.write',
  'admin.email_config.fetch',
  'admin.audit.read',
  'admin.approvals.read',
  'admin.policy.write',
  'admin.policy.delete',
  'admin.tools.read',
  'admin.plugins.read',
  'admin.output_guard.read',
  'admin.output_guard.write',
  'admin.output_guard.preview',
  ...PLUGIN_ADMIN_RBAC_ACTIONS,
  'admin.skills.read',
  'admin.skills.write',
  'admin.skills.unblock',
  'admin.skills.upload',
  'admin.jobs.read',
  'admin.jobs.write',
  'admin.jobs.delete',
  'admin.terminal.start',
  'admin.terminal.stop',
  'admin.terminal.stream',
  'admin.gateway.shutdown',
  'admin.gateway.restart',
] as const;

export type AdminRbacAction = (typeof ADMIN_RBAC_ACTIONS)[number];

// The routes agent tools call back into (all POST). The agent runtime's own
// credential claims only `agent.runtime`, so this list is everything a
// worker, task container, or skill script can reach on the gateway.
// HTTP checks the outgoing verb separately. All mixed-effect callbacks
// stay closed, including callbacks from already-running skill scripts.
const READ_ONLY_CALLBACKS: ReadonlySet<string> = new Set([
  '/api/browser/take-over/status',
  '/api/cost-estimate',
  '/api/http/request',
]);

export function runtimeRouteAllowsReadOnly(pathname: string): boolean {
  return READ_ONLY_CALLBACKS.has(pathname);
}

const AGENT_RUNTIME_ROUTES: ReadonlySet<string> = new Set([
  ...READ_ONLY_CALLBACKS,
  NOTES_RUNTIME_PATH,
  '/api/browser/payment-card',
  '/api/browser/sign-in',
  '/api/browser/take-over',
  '/api/browser/take-over/close',
  '/api/browser/tool',
  '/api/call-user',
  '/api/delegate',
  '/api/device-data',
  '/api/discord/action',
  '/api/interactive-escalations',
  '/api/message/action',
  '/api/plugin/tool',
  '/api/preferences',
  '/api/scheduler/task',
  '/api/secret/inject',
  '/api/todo',
  '/api/track',
  '/api/trigger',
  '/api/work',
  SHELL_RUNTIME_ENV_PATH,
]);

const ADMIN_READ_ACTIONS = [
  'admin.overview.read',
  'admin.tunnel.read',
  'admin.statistics.read',
  'admin.logs.read',
  'admin.team.read',
  'admin.agents.read',
  'admin.hybridai.bots.read',
  'admin.agent_scoreboard.read',
  'admin.models.read',
  'admin.sessions.read',
  'admin.email.read',
  'admin.scheduler.read',
  'admin.channels.read',
  'admin.connectors.read',
  'admin.mcp.read',
  'admin.config.read',
  'admin.a2a.read',
  'admin.fleet.read',
  'admin.signal.read',
  'admin.email_config.fetch',
  'admin.audit.read',
  'admin.approvals.read',
  'admin.tools.read',
  'admin.plugins.read',
  'admin.output_guard.read',
  'admin.distill.read',
  'admin.skills.read',
  'admin.jobs.read',
  'apps.read',
  'apps.view',
  'apps.bridge',
] as const satisfies readonly AdminRbacAction[];

const ADMIN_AUDITOR_ACTIONS = [
  ...ADMIN_READ_ACTIONS,
  'secret.list_metadata',
] as const satisfies readonly AdminRbacAction[];

export const ADMIN_RBAC_ROLE_ACTIONS = {
  'admin.viewer': ADMIN_READ_ACTIONS,
  'admin.operator': [
    ...ADMIN_READ_ACTIONS,
    'admin.tunnel.reconnect',
    'admin.tunnel.stop',
    'admin.sessions.delete',
    'admin.scheduler.write',
    'admin.scheduler.delete',
    'admin.distill.write',
    'admin.distill.delete',
    'admin.jobs.write',
    'admin.jobs.delete',
  ],
  'admin.integrations_manager': [
    ...ADMIN_READ_ACTIONS,
    'admin.team.write',
    'admin.agents.write',
    'admin.agents.delete',
    'admin.models.write',
    'admin.channels.write',
    'admin.mcp.write',
    'admin.mcp.delete',
    'admin.webhook_targets.write',
    'admin.a2a.write',
    'admin.a2a.delete',
    'admin.signal.write',
  ],
  'admin.config_manager': [
    ...ADMIN_READ_ACTIONS,
    'admin.tunnel.write',
    'admin.config.write',
    'admin.config.reload',
    'admin.models.write',
    'admin.channels.write',
    'admin.mcp.write',
    'admin.mcp.delete',
    'admin.webhook_targets.write',
    'admin.email_config.fetch',
  ],
  'admin.security_manager': [
    ...ADMIN_READ_ACTIONS,
    ...ADMIN_SECRET_RBAC_ACTIONS,
    ...ADMIN_TOKEN_RBAC_ACTIONS,
    'admin.policy.write',
    'admin.policy.delete',
    'admin.output_guard.write',
    'admin.output_guard.preview',
    'admin.skills.write',
    'admin.skills.unblock',
    'admin.skills.upload',
  ],
  'admin.terminal_operator': [
    'admin.overview.read',
    'admin.jobs.read',
    'admin.terminal.start',
    'admin.terminal.stop',
    'admin.terminal.stream',
  ],
  'admin.full': ADMIN_RBAC_ACTIONS,
  'admin:owner': ADMIN_RBAC_ACTIONS,
  'admin:operator': [
    ...ADMIN_AUDITOR_ACTIONS,
    'admin.tunnel.write',
    'admin.tunnel.reconnect',
    'admin.tunnel.stop',
    'admin.team.write',
    'admin.agents.write',
    'admin.models.write',
    'admin.sessions.delete',
    'admin.email.delete',
    'admin.scheduler.write',
    'admin.scheduler.delete',
    'admin.channels.write',
    'admin.mcp.write',
    'admin.mcp.delete',
    'admin.config.reload',
    'admin.webhook_targets.write',
    'admin.a2a.write',
    'admin.a2a.delete',
    'admin.signal.write',
    'admin.policy.write',
    'admin.policy.delete',
    'admin.output_guard.write',
    'admin.output_guard.preview',
    'admin.distill.write',
    'admin.distill.delete',
    'admin.skills.write',
    'admin.skills.unblock',
    'admin.skills.upload',
    'admin.jobs.write',
    'admin.jobs.delete',
    'admin.terminal.start',
    'admin.terminal.stop',
    'admin.terminal.stream',
    'admin.gateway.restart',
  ],
  'admin:auditor': ADMIN_AUDITOR_ACTIONS,
  'admin:secret-manager': ADMIN_SECRET_RBAC_ACTIONS,
} as const satisfies Record<string, readonly AdminRbacAction[]>;

export const ADMIN_RBAC_ROLE_BUNDLES = {
  'admin:auditor': ADMIN_RBAC_ROLE_ACTIONS['admin:auditor'],
  'admin:operator': ADMIN_RBAC_ROLE_ACTIONS['admin:operator'],
  'admin:owner': ADMIN_RBAC_ROLE_ACTIONS['admin:owner'],
  'admin:secret-manager': ADMIN_RBAC_ROLE_ACTIONS['admin:secret-manager'],
} as const satisfies Record<string, readonly AdminRbacAction[]>;

export type AdminRbacRole = keyof typeof ADMIN_RBAC_ROLE_ACTIONS;

/**
 * Actions an agent-scoped API token (one carrying an `agentIds` claim) may
 * hold. Everything else is either not agent-aware (admin, apps, media) or can
 * reach other agents (commands, OpenAI-compatible, voice), so it is refused.
 */
export const AGENT_SCOPED_TOKEN_ACTIONS = [
  'chat.send',
  'agents.read',
] as const satisfies readonly AdminRbacAction[];

/**
 * Agent ids an API token is restricted to, or `null` when the token carries no
 * `agentIds` claim (unrestricted). A malformed claim, including a single
 * non-string or blank entry, yields an empty list so it fails closed.
 */
export function readAgentScopeClaim(
  payload: Record<string, unknown> | null,
): string[] | null {
  if (!payload || !Object.hasOwn(payload, 'agentIds')) return null;
  const value = payload.agentIds;
  if (!Array.isArray(value)) return [];
  const agentIds: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim()) return [];
    agentIds.push(entry.trim());
  }
  return agentIds;
}

export function isAgentScopedTokenAction(action: string): boolean {
  return (AGENT_SCOPED_TOKEN_ACTIONS as readonly string[]).includes(action);
}

function readClaimValue(
  payload: Record<string, unknown>,
  key: 'actions' | 'scope' | 'role' | 'roles',
): unknown {
  return Object.hasOwn(payload, key) ? payload[key] : undefined;
}

function addStringClaims(
  claims: Set<string>,
  value: unknown,
  splitPattern: RegExp,
): void {
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string' && entry.trim()) {
        claims.add(entry.trim());
      }
    }
    return;
  }
  if (typeof value !== 'string') return;
  for (const entry of value.split(splitPattern)) {
    if (entry.trim()) claims.add(entry.trim());
  }
}

function isAdminRbacRole(value: string): value is AdminRbacRole {
  return Object.hasOwn(ADMIN_RBAC_ROLE_ACTIONS, value);
}

export function collectAdminRoleClaims(
  payload: Record<string, unknown> | null,
): Set<string> {
  const roles = new Set<string>();
  if (!payload) return roles;
  addStringClaims(roles, readClaimValue(payload, 'role'), /[,\s]+/);
  addStringClaims(roles, readClaimValue(payload, 'roles'), /[,\s]+/);
  return roles;
}

export function collectAdminActionClaims(
  payload: Record<string, unknown> | null,
): Set<string> | null {
  if (!payload) return null;
  const hasRbacClaims =
    Object.hasOwn(payload, 'actions') ||
    Object.hasOwn(payload, 'scope') ||
    Object.hasOwn(payload, 'role') ||
    Object.hasOwn(payload, 'roles');
  if (!hasRbacClaims) return null;

  const claims = new Set<string>();

  addStringClaims(claims, readClaimValue(payload, 'actions'), /[,\s]+/);

  for (const role of collectAdminRoleClaims(payload)) {
    if (!isAdminRbacRole(role)) continue;
    for (const action of ADMIN_RBAC_ROLE_ACTIONS[role]) {
      claims.add(action);
    }
  }

  addStringClaims(claims, readClaimValue(payload, 'scope'), /\s+/);

  return claims;
}

function hasWildcardClaim(
  claims: Set<string>,
  action: AdminRbacAction,
): boolean {
  if (claims.has('*')) return true;
  const segments = action.split('.');
  while (segments.length > 0) {
    if (claims.has(`${segments.join('.')}:*`)) return true;
    segments.pop();
  }
  return false;
}

/**
 * The actions a caller's credential claims, for passing along with a command;
 * undefined for an unscoped caller (no RBAC claims), who may do everything.
 */
export function adminActionClaimList(
  payload: Record<string, unknown> | null,
): string[] | undefined {
  const claims = collectAdminActionClaims(payload);
  return claims ? [...claims] : undefined;
}

/** `isAdminActionAllowed` for claims already collected by `adminActionClaimList`. */
export function isAdminActionClaimed(
  claims: readonly string[] | undefined,
  action: AdminRbacAction,
): boolean {
  if (!claims) return true;
  const set = new Set(claims);
  return set.has(action) || hasWildcardClaim(set, action);
}

export function isAdminActionAllowed(
  payload: Record<string, unknown> | null,
  action: AdminRbacAction,
): boolean {
  if (!payload) return true;
  const claims = collectAdminActionClaims(payload);
  if (!claims) return true;
  return claims.has(action) === true || hasWildcardClaim(claims, action);
}

/**
 * Agent turns on the OpenAI-compatible surface need `openai.api`. The agent
 * runtime reaches only tool-less decision completions, which skill helpers use
 * to have a model review their output without starting another agent turn.
 */
export function resolveOpenAICompatibleAccess(
  payload: Record<string, unknown> | null,
  pathname: string,
  method: string,
): 'full' | 'decision' | 'denied' {
  if (isAdminActionAllowed(payload, 'openai.api')) return 'full';
  if (
    pathname === '/v1/chat/completions' &&
    method.toUpperCase() === 'POST' &&
    isAdminActionAllowed(payload, 'agent.runtime')
  ) {
    return 'decision';
  }
  return 'denied';
}

function actionForReadWriteDelete(
  method: string,
  readAction: AdminRbacAction,
  writeAction: AdminRbacAction,
  deleteAction?: AdminRbacAction,
): AdminRbacAction | null {
  if (method === 'GET') return readAction;
  if (method === 'POST' || method === 'PUT') return writeAction;
  if (method === 'DELETE') return deleteAction || writeAction;
  return null;
}

function isPathOrChild(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function resolveAdminRbacAction(
  pathname: string,
  rawMethod: string,
): AdminRbacAction | null {
  const method = rawMethod.toUpperCase();
  // `/api/events` streams the same overview snapshot (2026-12-04, audit S5).
  if (
    (pathname === '/api/admin/overview' || pathname === '/api/events') &&
    method === 'GET'
  ) {
    return 'admin.overview.read';
  }
  if (pathname === '/api/admin/secrets' && method === 'GET') {
    return 'secret.list_metadata';
  }
  if (pathname.startsWith('/api/admin/secrets/')) {
    if (method === 'PUT') return 'secret.overwrite';
    if (method === 'DELETE') return 'secret.unset';
    return null;
  }
  if (pathname === '/api/admin/tokens') {
    if (method === 'GET') return 'admin.tokens.read';
    if (method === 'POST') return 'admin.tokens.create';
    return null;
  }
  if (pathname.startsWith('/api/admin/tokens/')) {
    if (method === 'DELETE') return 'admin.tokens.revoke';
    return null;
  }
  // Answering a device request mints a token, so even looking one up needs this.
  if (pathname.startsWith('/api/admin/devices/')) return 'admin.tokens.create';
  if (pathname.startsWith('/v1/')) {
    return 'openai.api';
  }
  if (method === 'POST' && AGENT_RUNTIME_ROUTES.has(pathname)) {
    return 'agent.runtime';
  }
  if (pathname.startsWith('/api/push/')) return 'chat.send';
  if (pathname === '/api/chat' && method === 'POST') {
    return 'chat.send';
  }
  // Command discovery reveals only the menu, not chats or model output.
  if (pathname === '/api/chat/commands' && method === 'GET') {
    return 'chat.send';
  }
  // The rest of the caller's own running turn; it never starts one, and the
  // turn is named by the caller and the request.
  if (pathname === '/api/chat/rejoin' && method === 'POST') {
    return 'chat.send';
  }
  // A file sent with a message is part of chatting: the upload only lands in
  // the uploaded-media cache, and a turn that names it is `chat.send` again.
  if (pathname === '/api/media/upload' && method === 'POST') {
    return 'chat.send';
  }
  // A chat's own replies are part of chatting; the route checks ownership.
  if (pathname === '/api/chat/message' && method === 'GET') {
    return 'chat.send';
  }
  // Reacting to a reply in a chat the caller chats in; the route checks
  // ownership and runs no turn.
  if (pathname === '/api/chat/reaction' && method === 'POST') {
    return 'chat.send';
  }
  // A note for the caller's own running turn is part of chatting; the route
  // checks the session is the caller's.
  if (pathname === '/api/chat/steer' && method === 'POST') {
    return 'chat.send';
  }
  if (pathname === '/api/history' && method === 'GET') {
    return 'chat.history';
  }
  // 2026-10-09 (product owner): the user's scopes go with chatting, so phone
  // tokens manage them; the agent runtime's token cannot.
  if (pathname === '/api/scopes' || pathname.startsWith('/api/scopes/')) {
    return 'chat.send';
  }
  if (pathname === NOTES_PATH) {
    if (method === 'GET') return 'notes.read';
    if (method === 'POST') return 'notes.write';
    return null;
  }
  if (pathname === SYSTEM_FILES_PATH) {
    if (method === 'GET') return 'system_files.read';
    if (method === 'PUT' || method === 'POST') return 'system_files.write';
    return null;
  }
  // What the agents remember, and changing it one memory at a time; see
  // `gateway/data-controls.ts`.
  if (isPathOrChild(pathname, DATA_CONTROLS_PATH)) {
    if (method === 'GET') return 'data_controls.read';
    if (method === 'POST') return 'data_controls.write';
    return null;
  }
  if (pathname === '/api/artifact' && method === 'GET') {
    return 'artifacts.read';
  }
  // A view shown in a reply reads through its own MCP server, as the agent the
  // caller chats with may; the route lets a view call read-only tools only.
  // No new action, so paired phones draw views without pairing again (agent
  // call, 2026-12-10, pending owner review).
  if (pathname === MCP_APP_REQUEST_PATH && method === 'POST') {
    return 'chat.send';
  }
  // 2026-10-03 (product owner): a client that may open the lists replies link
  // to may also tick their items. The route flips only a `[ ]`/`[x]` mark in
  // an agent-workspace `.md` file and answers with the file, which it may
  // read anyway; phone tokens already carry `artifacts.read`, so ticking
  // works without pairing again. A separate write action was deferred.
  if (pathname === '/api/artifact/checklist' && method === 'POST') {
    return 'artifacts.read';
  }
  if (pathname === '/api/chat/voice/token' && method === 'POST') {
    return 'voice.session';
  }
  // Declining a call from Hy is the phone's answer to a call; the route
  // checks the call is the caller's (`call-user.ts`).
  if (
    pathname.startsWith('/api/chat/voice/calls/') &&
    pathname.endsWith('/decline') &&
    method === 'POST'
  ) {
    return 'voice.session';
  }
  // Website sign-ins go in and come out only as site names; see
  // `gateway-browser-sign-ins.ts`.
  if (pathname === '/api/sign-ins' && (method === 'GET' || method === 'POST')) {
    return 'sign_ins.manage';
  }
  if (pathname === SIGN_IN_ONCE_PATH && method === 'POST') {
    return 'sign_ins.manage';
  }
  if (pathname.startsWith('/api/sign-ins/') && method === 'DELETE') {
    return 'sign_ins.manage';
  }
  // A payment card for the agent's browser goes in the same way and never
  // comes out; see `browser-payment-cards.ts`.
  if (pathname === '/api/payment-cards' && method === 'POST') {
    return 'sign_ins.manage';
  }
  // The user drives the agent's browser; see `browser-take-over.ts`.
  if (
    (pathname === '/api/browser/take-over/connect' ||
      pathname === '/api/browser/take-over/finish') &&
    method === 'POST'
  ) {
    return 'browser.control';
  }
  if (pathname === '/api/command' && method === 'POST') {
    return 'chat.send';
  }
  if (pathname === '/api/status' && method === 'GET') {
    return 'status.read';
  }
  if (
    (pathname === '/api/agents' || pathname === '/api/agents/list') &&
    method === 'GET'
  ) {
    return 'agents.read';
  }
  if (pathname === '/api/apps') {
    return method === 'GET' ? 'apps.read' : null;
  }
  if (pathname.startsWith('/api/apps/')) {
    if (pathname.endsWith('/view')) {
      return method === 'GET' ? 'apps.view' : null;
    }
    if (pathname.endsWith('/bridge/tool')) {
      return method === 'POST' ? 'apps.bridge' : null;
    }
    if (pathname.includes('/publications')) {
      if (method === 'GET') return 'apps.read';
      if (method === 'POST' || method === 'DELETE') return 'apps.write';
      return null;
    }
    if (method === 'GET') return 'apps.read';
    if (method === 'PATCH') return 'apps.write';
    if (method === 'DELETE') return 'apps.delete';
    return null;
  }
  if (pathname === '/api/admin/tunnel') {
    if (method === 'GET') return 'admin.tunnel.read';
    if (method === 'PUT') return 'admin.tunnel.write';
    return null;
  }
  if (pathname === '/api/admin/tunnel/reconnect' && method === 'POST') {
    return 'admin.tunnel.reconnect';
  }
  if (pathname === '/api/admin/tunnel/stop' && method === 'POST') {
    return 'admin.tunnel.stop';
  }
  if (pathname === '/api/admin/statistics' && method === 'GET') {
    return 'admin.statistics.read';
  }
  if (pathname === '/api/admin/logs' && method === 'GET') {
    return 'admin.logs.read';
  }
  if (isPathOrChild(pathname, '/api/admin/team-structure')) {
    if (method === 'GET') return 'admin.team.read';
    if (method === 'POST') return 'admin.team.write';
    return null;
  }
  if (isPathOrChild(pathname, '/api/admin/agents')) {
    if (
      method === 'POST' &&
      /^\/api\/admin\/agents\/[^/]+\/(reset|adopt)$/.test(pathname)
    )
      return 'admin.agents.delete';
    if (method === 'GET') return 'admin.agents.read';
    if (method === 'POST' || method === 'PUT') return 'admin.agents.write';
    if (method === 'DELETE') return 'admin.agents.delete';
    return null;
  }
  if (pathname === '/api/admin/hybridai/bots' && method === 'GET') {
    return 'admin.hybridai.bots.read';
  }
  if (pathname === '/api/admin/agent-scoreboard' && method === 'GET') {
    return 'admin.agent_scoreboard.read';
  }
  if (pathname === '/api/admin/local-models') {
    if (method === 'GET') return 'admin.models.read';
    if (method === 'POST') return 'admin.local_models.manage';
    return null;
  }
  if (pathname === '/api/admin/models') {
    if (method === 'GET') return 'admin.models.read';
    if (method === 'PUT') return 'admin.models.write';
    return null;
  }
  if (pathname === RELATIONSHIP_MEMORY_PATH) {
    return method === 'GET' ? 'admin.sessions.read' : null;
  }
  if (pathname === '/api/admin/sessions') {
    if (method === 'GET') return 'admin.sessions.read';
    if (method === 'DELETE') return 'admin.sessions.delete';
    return null;
  }
  if (
    pathname === '/api/admin/email' ||
    pathname === '/api/admin/email/messages' ||
    pathname === '/api/admin/email/message'
  ) {
    if (method === 'GET') return 'admin.email.read';
    if (pathname === '/api/admin/email/message' && method === 'DELETE') {
      return 'admin.email.delete';
    }
    return null;
  }
  if (pathname === '/api/admin/scheduler') {
    if (method === 'GET') return 'admin.scheduler.read';
    if (method === 'POST' || method === 'PUT') return 'admin.scheduler.write';
    if (method === 'DELETE') return 'admin.scheduler.delete';
    return null;
  }
  if (pathname === '/api/admin/msteams/users') {
    if (method === 'GET') return 'admin.channels.read';
    if (method === 'PUT') return 'admin.channels.write';
    return null;
  }
  if (pathname === '/api/admin/msteams/users/personal-agent') {
    return method === 'POST' ? 'admin.agents.write' : null;
  }
  if (pathname === '/api/admin/channels' && method === 'GET') {
    return 'admin.channels.read';
  }
  if (
    (pathname === '/api/admin/msteams/tab-manifest' ||
      pathname === '/api/admin/msteams/tab-status') &&
    method === 'GET'
  ) {
    return 'admin.config.read';
  }
  if (pathname === '/api/admin/mcp') {
    return actionForReadWriteDelete(
      method,
      'admin.mcp.read',
      'admin.mcp.write',
      'admin.mcp.delete',
    );
  }
  if (pathname === '/api/admin/mcp/oauth/status' && method === 'GET') {
    return 'admin.mcp.read';
  }
  // 2026-09-23, admin route RBAC gap fix: MCP OAuth tokens belong to the server
  // entry like its headers, so connect/disconnect need MCP write, not the
  // `secret.*` actions that gate gateway-wide connector credentials.
  if (
    (pathname === '/api/admin/mcp/oauth/start' ||
      pathname === '/api/admin/mcp/oauth/logout') &&
    method === 'POST'
  ) {
    return 'admin.mcp.write';
  }
  if (pathname === '/api/admin/connectors') {
    return method === 'GET' ? 'admin.connectors.read' : null;
  }
  if (pathname === '/api/admin/connectors/hybridai/key' && method === 'PUT') {
    return 'secret.overwrite';
  }
  if (pathname === '/api/admin/connectors/oauth/start' && method === 'POST') {
    return 'secret.overwrite';
  }
  if (pathname === '/api/admin/connectors/test' && method === 'POST') {
    return 'admin.connectors.read';
  }
  if (pathname === '/api/admin/connectors/logout' && method === 'POST') {
    return 'secret.unset';
  }
  if (
    pathname === '/api/admin/config' ||
    pathname === '/api/admin/safety-rules'
  ) {
    if (method === 'GET') return 'admin.config.read';
    if (method === 'PUT') return 'admin.config.write';
    return null;
  }
  if (pathname === '/api/admin/config/reload' && method === 'POST') {
    return 'admin.config.reload';
  }
  if (
    (pathname === '/api/admin/slack-webhook-targets' ||
      pathname === '/api/admin/discord-webhook-targets') &&
    (method === 'POST' || method === 'PUT')
  ) {
    return 'admin.webhook_targets.write';
  }
  if (
    (pathname === '/api/admin/a2a/inbox' ||
      pathname === '/api/admin/a2a/outbox/status') &&
    method === 'GET'
  ) {
    return 'admin.a2a.read';
  }
  if (pathname === '/api/admin/a2a/local-mode' && method === 'PUT') {
    return 'admin.a2a.write';
  }
  if (pathname === '/api/admin/a2a/e2ee-required' && method === 'PUT') {
    return 'admin.a2a.write';
  }
  if (pathname === '/api/admin/a2a/trust') {
    return actionForReadWriteDelete(
      method,
      'admin.a2a.read',
      'admin.a2a.write',
      'admin.a2a.delete',
    );
  }
  if (pathname === '/api/admin/a2a/pairing/preview' && method === 'POST') {
    return 'admin.a2a.read';
  }
  if (
    (pathname === '/api/admin/a2a/pairing' ||
      pathname === '/api/admin/a2a/pairing/approve' ||
      pathname === '/api/admin/a2a/pairing/decline') &&
    method === 'POST'
  ) {
    return 'admin.a2a.write';
  }
  if (pathname === '/api/admin/fleet-topology' && method === 'GET') {
    return 'admin.fleet.read';
  }
  if (pathname === '/api/admin/signal/link') {
    if (method === 'GET') return 'admin.signal.read';
    if (method === 'POST') return 'admin.signal.write';
    return null;
  }
  if (pathname === '/api/admin/email-config/fetch' && method === 'GET') {
    return 'admin.email_config.fetch';
  }
  if (pathname === '/api/admin/audit' && method === 'GET') {
    return 'admin.audit.read';
  }
  if (pathname === '/api/admin/approval-settings') {
    if (method === 'GET') return 'admin.approvals.read';
    if (method === 'PUT') return 'admin.policy.write';
    return null;
  }
  if (pathname === '/api/admin/approvals' && method === 'GET') {
    return 'admin.approvals.read';
  }
  if (pathname === '/api/admin/policy') {
    if (method === 'PUT') return 'admin.policy.write';
    if (method === 'DELETE') return 'admin.policy.delete';
    return null;
  }
  if (
    pathname === '/api/admin/tools/local-settings' ||
    pathname === '/api/admin/skills/local-settings'
  ) {
    if (method === 'GET')
      return pathname.includes('/tools/')
        ? 'admin.tools.read'
        : 'admin.skills.read';
    if (method === 'PUT') return 'admin.config.write';
    return null;
  }
  if (pathname === '/api/admin/tools' && method === 'GET') {
    return 'admin.tools.read';
  }
  if (pathname === '/api/admin/plugins' && method === 'GET') {
    return 'admin.plugins.read';
  }
  if (pathname === '/api/admin/output-guard') {
    if (method === 'GET') return 'admin.output_guard.read';
    if (method === 'PUT') return 'admin.output_guard.write';
    return null;
  }
  if (pathname === '/api/admin/output-guard/preview' && method === 'POST') {
    return 'admin.output_guard.preview';
  }
  if (pathname === '/api/admin/skills') {
    if (method === 'GET') return 'admin.skills.read';
    if (method === 'POST' || method === 'PUT') return 'admin.skills.write';
    return null;
  }
  if (pathname === '/api/admin/skills/unblock' && method === 'POST') {
    return 'admin.skills.unblock';
  }
  if (pathname === '/api/admin/skills/upload' && method === 'POST') {
    return 'admin.skills.upload';
  }
  if (isPathOrChild(pathname, '/api/admin/skills')) {
    if (method === 'GET') return 'admin.skills.read';
    if (method === 'PUT') return 'admin.skills.write';
    return null;
  }
  if (
    pathname === '/api/admin/jobs/context' ||
    pathname === '/api/admin/jobs/budgets' ||
    pathname === '/api/admin/jobs/blocked'
  ) {
    return method === 'GET' ? 'admin.jobs.read' : null;
  }
  if (pathname === '/api/admin/jobs/edges') {
    if (method === 'GET') return 'admin.jobs.read';
    if (method === 'POST') return 'admin.jobs.write';
    if (method === 'DELETE') return 'admin.jobs.delete';
    return null;
  }
  if (pathname === '/api/admin/jobs/edge-revisions') {
    if (method === 'GET') return 'admin.jobs.read';
    if (method === 'POST') return 'admin.jobs.write';
    return null;
  }
  if (pathname === '/api/admin/terminal') {
    if (method === 'POST') return 'admin.terminal.start';
    if (method === 'DELETE') return 'admin.terminal.stop';
    return null;
  }
  if (pathname === '/api/admin/terminal/stream' && method === 'GET') {
    return 'admin.terminal.stream';
  }
  if (pathname === '/api/admin/shutdown' && method === 'POST') {
    return 'admin.gateway.shutdown';
  }
  if (pathname === '/api/admin/restart' && method === 'POST') {
    return 'admin.gateway.restart';
  }
  return null;
}
