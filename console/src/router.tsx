import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
  useRouterState,
} from '@tanstack/react-router';
import { useEffect } from 'react';
import { AppShell } from './components/app-shell';
import { updateBrowserTitle } from './lib/browser-title';

function optionalStringSearchValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function BrowserTitle() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });

  useEffect(() => {
    updateBrowserTitle(pathname);
  }, [pathname]);

  return null;
}

function RootRouteComponent() {
  return (
    <>
      <BrowserTitle />
      <Outlet />
    </>
  );
}

const rootRoute = createRootRoute({
  component: RootRouteComponent,
});

function AppShellRouteComponent() {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

const adminLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_admin_layout',
  component: AppShellRouteComponent,
});

const legacyAgentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/agents',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/agents',
      search: { tab: 'scoreboard' },
      replace: true,
    });
  },
});

const dashboardRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin',
  component: lazyRouteComponent(
    () => import('./routes/dashboard'),
    'DashboardPage',
  ),
});

const activityRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/activity',
  validateSearch: (search: Record<string, unknown>) => {
    const tab = optionalStringSearchValue(search.tab);
    const range = optionalStringSearchValue(search.range);
    const q = optionalStringSearchValue(search.q);
    const sessionId = optionalStringSearchValue(search.sessionId);
    return {
      ...(tab ? { tab } : {}),
      ...(range ? { range } : {}),
      ...(q ? { q } : {}),
      ...(sessionId ? { sessionId } : {}),
    };
  },
  component: lazyRouteComponent(
    () => import('./routes/activity'),
    'ActivityPage',
  ),
});

const legacyStatisticsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/statistics',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/activity',
      search: { tab: 'usage' },
      replace: true,
    });
  },
});

const networkPolicyRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/network-policy',
  component: lazyRouteComponent(
    () => import('./routes/approvals'),
    'ApprovalsPage',
  ),
});

const securityRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/security',
  validateSearch: (search: Record<string, unknown>) => {
    const tab = optionalStringSearchValue(search.tab);
    return tab ? { tab } : {};
  },
  component: lazyRouteComponent(
    () => import('./routes/security'),
    'SecurityPage',
  ),
});

const safetyRulesRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/safety-rules',
  component: lazyRouteComponent(
    () => import('./routes/safety-rules'),
    'SafetyRulesPage',
  ),
});

const legacyApprovalsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/approvals',
  beforeLoad: () => {
    throw redirect({ to: '/admin/security', replace: true });
  },
});

const federationRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/federation',
  validateSearch: (search: Record<string, unknown>) => {
    const tab = optionalStringSearchValue(search.tab);
    return tab ? { tab } : {};
  },
  component: lazyRouteComponent(
    () => import('./routes/federation'),
    'FederationPage',
  ),
});

const legacyA2AInboxRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/a2a-inbox',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/federation',
      search: { tab: 'inbox' },
      replace: true,
    });
  },
});

const legacyA2ATrustRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/a2a-trust',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/federation',
      search: { tab: 'peers' },
      replace: true,
    });
  },
});

const agentsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/agents',
  validateSearch: (search: Record<string, unknown>) => {
    const tab = optionalStringSearchValue(search.tab);
    const agent = optionalStringSearchValue(search.agent);
    const file = optionalStringSearchValue(search.file);
    return {
      ...(tab ? { tab } : {}),
      ...(agent ? { agent } : {}),
      ...(file ? { file } : {}),
    };
  },
  component: lazyRouteComponent(
    () => import('./routes/agents-hub'),
    'AgentsHubPage',
  ),
});

const legacyAgentScoreboardRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/agent-scoreboard',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/agents',
      search: { tab: 'scoreboard' },
      replace: true,
    });
  },
});

const terminalRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/terminal',
  component: lazyRouteComponent(
    () => import('./routes/terminal'),
    'TerminalPage',
  ),
  pendingComponent: () => <div className="empty-state">Loading terminal…</div>,
});

const gatewayRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/gateway',
  component: lazyRouteComponent(
    () => import('./routes/gateway'),
    'GatewayPage',
  ),
});

const logsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/logs',
  component: lazyRouteComponent(() => import('./routes/logs'), 'LogsPage'),
});

const fleetTopologyRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/fleet-topology',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/federation',
      search: { tab: 'topology' },
      replace: true,
    });
  },
});

const sessionsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/sessions',
  validateSearch: (search: Record<string, unknown>) => ({
    sessionId: optionalStringSearchValue(search.sessionId),
  }),
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/admin/activity',
      search: { tab: 'sessions', sessionId: search.sessionId },
      replace: true,
    });
  },
});

const channelsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/channels',
  component: lazyRouteComponent(
    () => import('./routes/channels'),
    'ChannelsPage',
  ),
});

const legacyTeamsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/teams',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/connectors',
      hash: 'teams-sso',
      replace: true,
    });
  },
});

const emailRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/email',
  component: lazyRouteComponent(() => import('./routes/email'), 'EmailPage'),
});

const configRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/config',
  validateSearch: (search: Record<string, unknown>) => {
    const section = optionalStringSearchValue(search.section);
    const q = optionalStringSearchValue(search.q);
    return {
      ...(section ? { section } : {}),
      ...(q ? { q } : {}),
    };
  },
  component: lazyRouteComponent(() => import('./routes/config'), 'ConfigPage'),
});

const modelRoutingRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/model-routing',
  component: lazyRouteComponent(
    () => import('./routes/model-routing'),
    'ModelRoutingPage',
  ),
});

const modelsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/models',
  component: lazyRouteComponent(() => import('./routes/models'), 'ModelsPage'),
});

const automationRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/automation',
  validateSearch: (search: Record<string, unknown>) => {
    const tab = optionalStringSearchValue(search.tab);
    const jobId = optionalStringSearchValue(search.jobId);
    return {
      ...(tab ? { tab } : {}),
      ...(jobId ? { jobId } : {}),
    };
  },
  component: lazyRouteComponent(
    () => import('./routes/automation'),
    'AutomationPage',
  ),
});

const schedulerRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/scheduler',
  validateSearch: (search: Record<string, unknown>) => ({
    jobId: optionalStringSearchValue(search.jobId),
  }),
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/admin/automation',
      search: { tab: 'schedules', jobId: search.jobId },
      replace: true,
    });
  },
});

const jobsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/jobs',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/automation',
      search: { tab: 'work-queue' },
      replace: true,
    });
  },
});

const localModelsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/local-models',
  component: lazyRouteComponent(
    () => import('./routes/local-models'),
    'LocalModelsPage',
  ),
});

const routingEvaluatorRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/routing-evaluator',
  component: lazyRouteComponent(
    () => import('./routes/routing-evaluator'),
    'RoutingEvaluatorPage',
  ),
});

const distillRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/distill',
  component: lazyRouteComponent(
    () => import('./routes/distill'),
    'DistillPage',
  ),
});

const mcpRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/mcp',
  component: lazyRouteComponent(() => import('./routes/mcp'), 'McpPage'),
});

const publishedToolsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/published-tools',
  component: lazyRouteComponent(
    () => import('./routes/published-tools'),
    'PublishedToolsPage',
  ),
});

const ConnectorsPage = lazyRouteComponent(
  () => import('./routes/connectors'),
  'ConnectorsPage',
);
const TeamsPage = lazyRouteComponent(
  () => import('./routes/teams'),
  'TeamsPage',
);

function ConnectorsRouteComponent() {
  const hash = useRouterState({
    select: (state) => state.location.hash.replace(/^#/, ''),
  });

  return hash === 'teams-sso' ? <TeamsPage /> : <ConnectorsPage />;
}

const connectorsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/connectors',
  component: ConnectorsRouteComponent,
});

const auditRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/audit',
  validateSearch: (search: Record<string, unknown>) => {
    const q = optionalStringSearchValue(search.q);
    const range = optionalStringSearchValue(search.range);
    return {
      ...(q ? { q } : {}),
      ...(range ? { range } : {}),
    };
  },
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/admin/activity',
      search: {
        tab: 'audit',
        q: search.q,
        range: search.range,
      },
      replace: true,
    });
  },
});

const skillsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/skills',
  component: lazyRouteComponent(() => import('./routes/skills'), 'SkillsPage'),
});

const skillDetailRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/skills/$skillName',
  component: lazyRouteComponent(
    () => import('./routes/skill-detail'),
    'SkillsDetailPage',
  ),
});

const extensionsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/extensions',
  validateSearch: (search: Record<string, unknown>) => {
    const tab = optionalStringSearchValue(search.tab);
    return tab ? { tab } : {};
  },
  component: lazyRouteComponent(
    () => import('./routes/extensions'),
    'ExtensionsPage',
  ),
});

const pluginsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/plugins',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/extensions',
      search: { tab: 'plugins' },
      replace: true,
    });
  },
});

const outputGuardRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/output-guard',
  component: lazyRouteComponent(
    () => import('./routes/output-guard'),
    'OutputGuardPage',
  ),
});

const toolsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/tools',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/extensions',
      search: { tab: 'tools' },
      replace: true,
    });
  },
});

const credentialsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/credentials',
  validateSearch: (search: Record<string, unknown>) => {
    const tab = optionalStringSearchValue(search.tab);
    return tab ? { tab } : {};
  },
  component: lazyRouteComponent(
    () => import('./routes/credentials'),
    'CredentialsPage',
  ),
});

const secretsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/secrets',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/credentials',
      search: { tab: 'secrets' },
      replace: true,
    });
  },
});

const tokensRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/tokens',
  beforeLoad: () => {
    throw redirect({
      to: '/admin/credentials',
      search: { tab: 'api-tokens' },
      replace: true,
    });
  },
});

const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/chat',
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    prompt?: string;
    send?: string;
    agent?: string;
    app?: string;
    category?: string;
    kind?: string;
  } => {
    const prompt = optionalStringSearchValue(search.prompt);
    const send = optionalStringSearchValue(search.send);
    const agent = optionalStringSearchValue(search.agent);
    const app = optionalStringSearchValue(search.app);
    const category = optionalStringSearchValue(search.category);
    const kind = optionalStringSearchValue(search.kind);
    return {
      ...(prompt ? { prompt } : {}),
      ...(send ? { send } : {}),
      ...(agent ? { agent } : {}),
      ...(app ? { app } : {}),
      ...(category ? { category } : {}),
      ...(kind ? { kind } : {}),
    };
  },
  component: lazyRouteComponent(() => import('./routes/chat'), 'ChatPage'),
  pendingComponent: () => <div className="empty-state">Loading chat…</div>,
});

const chatSessionRoute = createRoute({
  getParentRoute: () => chatRoute,
  path: '$sessionId',
});

const appsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/apps',
  component: lazyRouteComponent(() => import('./routes/apps'), 'AppsPage'),
  pendingComponent: () => <div className="empty-state">Loading apps…</div>,
});

// A sibling of `/chat`, not a child: the chat route renders the chat page for
// every child, and a static segment outranks `/chat/$sessionId`.
const ideasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/chat/ideas',
  validateSearch: (search: Record<string, unknown>): { agent?: string } => {
    const agent = optionalStringSearchValue(search.agent);
    return agent ? { agent } : {};
  },
  component: lazyRouteComponent(() => import('./routes/ideas'), 'IdeasPage'),
  pendingComponent: () => <div className="empty-state">Loading ideas…</div>,
});

const relationshipMemoryRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/admin/memory',
  component: lazyRouteComponent(
    () => import('./routes/relationship-memory'),
    'RelationshipMemoryPage',
  ),
});

const routeTree = rootRoute.addChildren([
  adminLayoutRoute.addChildren([
    dashboardRoute,
    relationshipMemoryRoute,
    activityRoute,
    legacyStatisticsRoute,
    networkPolicyRoute,
    safetyRulesRoute,
    securityRoute,
    legacyApprovalsRoute,
    federationRoute,
    legacyA2AInboxRoute,
    legacyA2ATrustRoute,
    agentsRoute,
    legacyAgentScoreboardRoute,
    terminalRoute,
    gatewayRoute,
    logsRoute,
    fleetTopologyRoute,
    sessionsRoute,
    channelsRoute,
    legacyTeamsRoute,
    emailRoute,
    configRoute,
    modelsRoute,
    modelRoutingRoute,
    automationRoute,
    schedulerRoute,
    jobsRoute,
    distillRoute,
    routingEvaluatorRoute,
    localModelsRoute,
    connectorsRoute,
    mcpRoute,
    publishedToolsRoute,
    auditRoute,
    skillsRoute,
    skillDetailRoute,
    extensionsRoute,
    pluginsRoute,
    outputGuardRoute,
    toolsRoute,
    credentialsRoute,
    secretsRoute,
    tokensRoute,
  ]),
  legacyAgentsRoute,
  chatRoute.addChildren([chatSessionRoute]),
  ideasRoute,
  appsRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPendingComponent: () => (
    <div className="empty-state" role="status">
      Loading…
    </div>
  ),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
