import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AdminJobCard,
  AdminSchedulerJob,
  AdminSchedulerResponse,
  JobSession,
} from '../api/types';
import { renderWithProviders } from '../test-utils';
import { JobsPage } from './jobs';

const fetchBoardBudgetSummariesMock = vi.fn();
const fetchJobsContextMock = vi.fn();
const fetchSchedulerMock = vi.fn<() => Promise<AdminSchedulerResponse>>();
const moveSchedulerJobMock = vi.fn();
const navigateMock = vi.fn();
const resumeInteractiveEscalationMock = vi.fn();
const saveSchedulerJobMock = vi.fn();
const useAuthMock = vi.fn();

vi.mock('../api/client', () => ({
  fetchBoardBudgetSummaries: (...args: unknown[]) =>
    fetchBoardBudgetSummariesMock(...args),
  fetchJobsContext: (...args: unknown[]) => fetchJobsContextMock(...args),
  fetchScheduler: () => fetchSchedulerMock(),
  moveSchedulerJob: (...args: unknown[]) => moveSchedulerJobMock(...args),
  resumeInteractiveEscalation: (...args: unknown[]) =>
    resumeInteractiveEscalationMock(...args),
  saveSchedulerJob: (...args: unknown[]) => saveSchedulerJobMock(...args),
}));

vi.mock('../auth', () => ({
  useAuth: () => useAuthMock(),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}));

function makeConfigJob(
  overrides: Partial<AdminSchedulerJob> = {},
): AdminSchedulerJob {
  return {
    id: 'release-reminder',
    source: 'job',
    name: 'Release Reminder',
    description: 'Send the release reminder.',
    agentId: 'main',
    boardStatus: 'review',
    maxRetries: null,
    enabled: true,
    schedule: {
      kind: 'one_shot',
      at: null,
      everyMs: null,
      expr: null,
      tz: 'Europe/Berlin',
    },
    action: {
      kind: 'system_event',
      message: 'Release in 10 minutes.',
    },
    delivery: {
      kind: 'channel',
      channel: 'tui',
      to: 'tui',
      webhookUrl: '',
    },
    lastRun: '2026-04-12T18:44:15.000Z',
    lastStatus: 'success',
    lastError: null,
    nextRunAt: null,
    disabled: false,
    consecutiveErrors: 0,
    createdAt: null,
    sessionId: null,
    channelId: 'tui',
    taskId: null,
    ...overrides,
  };
}

function makeJobCard(overrides: Partial<AdminJobCard> = {}): AdminJobCard {
  return {
    id: 'edge-blocked',
    title: 'Edge Blocked',
    body: 'Waiting on another card.',
    owner: { type: 'agent', id: 'main' },
    column: 'in_review',
    status: 'ready',
    source: 'manual',
    parent: null,
    createdAt: '2026-04-12T18:40:00.000Z',
    updatedAt: '2026-04-12T18:44:15.000Z',
    blocked: true,
    edges: [
      {
        id: 'edge-1',
        fromCardId: 'edge-blocked',
        toCardId: 'edge-blocker',
        kind: 'blocked_by',
        createdAt: '2026-04-12T18:44:15.000Z',
      },
      {
        id: 'edge-2',
        fromCardId: 'edge-blocked',
        toCardId: 'related-card',
        kind: 'related',
        createdAt: '2026-04-12T18:44:16.000Z',
      },
    ],
    ...overrides,
  };
}

function makeJobSession(overrides: Partial<JobSession> = {}): JobSession {
  return {
    sessionId: 'scheduler:release-reminder',
    agentId: 'main',
    startedAt: '2026-04-12T18:40:00.000Z',
    lastActive: '2026-04-12T18:44:15.000Z',
    status: 'stopped',
    running: false,
    lastAnswer: 'Release in 10 minutes.',
    output: ['Release in 10 minutes.'],
    ...overrides,
  };
}

function renderJobsPage(): void {
  renderWithProviders(<JobsPage />);
}

describe('JobsPage', () => {
  beforeEach(() => {
    fetchJobsContextMock.mockReset();
    fetchBoardBudgetSummariesMock.mockReset();
    fetchSchedulerMock.mockReset();
    moveSchedulerJobMock.mockReset();
    navigateMock.mockReset();
    navigateMock.mockResolvedValue(undefined);
    resumeInteractiveEscalationMock.mockReset();
    saveSchedulerJobMock.mockReset();
    useAuthMock.mockReset();
    useAuthMock.mockReturnValue({
      token: 'test-token',
    });
    fetchJobsContextMock.mockResolvedValue({
      agents: [{ id: 'main', name: 'Main' }],
      cards: [],
      sessions: [],
      suspendedSessions: [],
    });
    fetchSchedulerMock.mockResolvedValue({
      proactiveQueue: { queued: 0, failed: 0, failedMessages: [] },
      jobs: [makeConfigJob()],
    });
    fetchBoardBudgetSummariesMock.mockResolvedValue({
      budgets: [],
    });
    resumeInteractiveEscalationMock.mockResolvedValue({
      session: {
        sessionId: 'session-2fa',
        status: 'resumed',
        modality: 'sms',
      },
      response: { kind: 'code', value: '123456' },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows the sent system event text when there is no scheduler session', async () => {
    renderJobsPage();

    await waitFor(() => {
      expect(screen.getByText('Release Reminder')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Release Reminder'));

    await waitFor(() => {
      expect(screen.getAllByText('Release in 10 minutes.').length).toBe(2);
    });
    expect(screen.getByText('Outputs')).toBeTruthy();
    expect(
      screen.queryByText('No outputs captured for this job yet.'),
    ).toBeNull();
    expect(screen.queryByText('Created')).toBeNull();
    expect(screen.queryByText('never')).toBeNull();
  });

  it('renders budget chips with threshold and currency formatting', async () => {
    fetchSchedulerMock.mockResolvedValue({
      proactiveQueue: { queued: 0, failed: 0, failedMessages: [] },
      jobs: [
        makeConfigJob({
          id: 'neutral-job',
          name: 'Neutral Budget',
          agentId: 'main',
        }),
        makeConfigJob({
          id: 'warn-job',
          name: 'Warn Budget',
          agentId: 'agent-warn',
        }),
        makeConfigJob({
          id: 'hard-job',
          name: 'Hard Budget',
          agentId: 'agent-hard',
        }),
        makeConfigJob({
          id: 'no-budget-job',
          name: 'No Budget',
          agentId: 'agent-no-budget',
        }),
      ],
    });
    fetchJobsContextMock.mockResolvedValue({
      agents: [
        { id: 'main', name: 'Main' },
        { id: 'agent-warn', name: 'Warn' },
        { id: 'agent-hard', name: 'Hard' },
        { id: 'agent-no-budget', name: 'No Budget Agent' },
      ],
      cards: [],
      sessions: [],
      suspendedSessions: [],
    });
    fetchBoardBudgetSummariesMock.mockResolvedValue({
      budgets: [
        {
          agentId: 'main',
          used: 3.4,
          cap: 60,
          unit: 'USD',
          currency: 'USD',
          percent: 79.5,
        },
        {
          agentId: 'agent-warn',
          used: 81,
          cap: 100,
          unit: 'USD',
          currency: 'USD',
          percent: 99.5,
        },
        {
          agentId: 'agent-hard',
          used: 12,
          cap: 10,
          unit: 'EUR',
          currency: 'EUR',
          percent: 120,
        },
      ],
    });

    renderJobsPage();

    const neutral = await screen.findByText('$3.40 / $60');
    const warn = await screen.findByText('$81 / $100');
    const hard = await screen.findByText('€12 / €10');

    expect(neutral.getAttribute('data-tone')).toBe('neutral');
    expect(neutral.getAttribute('title')).toBe('79% used');
    const neutralAgentRow = neutral.closest('.jobs-card-agent-row');
    expect(neutralAgentRow).not.toBeNull();
    expect(
      within(neutralAgentRow as HTMLElement).getByText('Main'),
    ).toBeTruthy();
    expect(warn.getAttribute('data-tone')).toBe('warn');
    expect(warn.getAttribute('title')).toBe('99% used');
    const warnAgentRow = warn.closest('.jobs-card-agent-row');
    expect(warnAgentRow).not.toBeNull();
    expect(within(warnAgentRow as HTMLElement).getByText('Warn')).toBeTruthy();
    expect(hard.getAttribute('data-tone')).toBe('hard');
    expect(hard.getAttribute('title')).toBe('120% used');
    const hardAgentRow = hard.closest('.jobs-card-agent-row');
    expect(hardAgentRow).not.toBeNull();
    expect(within(hardAgentRow as HTMLElement).getByText('Hard')).toBeTruthy();
    expect(screen.queryByText('$0 / $0')).toBeNull();
  });

  it('renders token budget chips with unit-aware threshold tones', async () => {
    fetchSchedulerMock.mockResolvedValue({
      proactiveQueue: { queued: 0, failed: 0, failedMessages: [] },
      jobs: [
        makeConfigJob({
          id: 'token-job',
          name: 'Token Budget',
          agentId: 'agent-token',
        }),
        makeConfigJob({
          id: 'token-warn-job',
          name: 'Token Warn Budget',
          agentId: 'agent-token-warn',
        }),
        makeConfigJob({
          id: 'token-hard-job',
          name: 'Token Hard Budget',
          agentId: 'agent-token-hard',
        }),
      ],
    });
    fetchJobsContextMock.mockResolvedValue({
      agents: [
        { id: 'agent-token', name: 'Token Agent' },
        { id: 'agent-token-warn', name: 'Token Warn Agent' },
        { id: 'agent-token-hard', name: 'Token Hard Agent' },
      ],
      cards: [],
      sessions: [],
      suspendedSessions: [],
    });
    fetchBoardBudgetSummariesMock.mockResolvedValue({
      budgets: [
        {
          agentId: 'agent-token',
          used: 12_400,
          cap: 100_000,
          unit: 'tokens',
          currency: 'USD',
          percent: 12.4,
        },
        {
          agentId: 'agent-token-warn',
          used: 80_000,
          cap: 100_000,
          unit: 'tokens',
          currency: 'USD',
          percent: 80,
        },
        {
          agentId: 'agent-token-hard',
          used: 101_000,
          cap: 100_000,
          unit: 'tokens',
          currency: 'USD',
          percent: 101,
        },
      ],
    });

    renderJobsPage();

    const token = await screen.findByText('12.4K / 100K tokens');
    const tokenWarn = await screen.findByText('80K / 100K tokens');
    const tokenHard = await screen.findByText('101K / 100K tokens');
    expect(token.getAttribute('data-tone')).toBe('neutral');
    expect(token.getAttribute('title')).toBe('12% used');
    expect(tokenWarn.getAttribute('data-tone')).toBe('warn');
    expect(tokenHard.getAttribute('data-tone')).toBe('hard');
  });

  it('uses the linked session start time as the created timestamp', async () => {
    fetchJobsContextMock.mockResolvedValue({
      agents: [{ id: 'main', name: 'Main' }],
      cards: [],
      sessions: [makeJobSession()],
      suspendedSessions: [],
    });
    fetchSchedulerMock.mockResolvedValue({
      proactiveQueue: { queued: 0, failed: 0, failedMessages: [] },
      jobs: [
        makeConfigJob({
          action: {
            kind: 'agent_turn',
            message: 'Draft the release reminder.',
          },
          lastStatus: 'success',
          sessionId: 'scheduler:release-reminder',
        }),
      ],
    });

    renderJobsPage();

    await waitFor(() => {
      expect(screen.getByText('Release Reminder')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Release Reminder'));

    await waitFor(() => {
      expect(screen.getByText('Created')).toBeTruthy();
    });
    expect(screen.queryByText('never')).toBeNull();
  });

  it.each([
    { running: false, column: 'Review jobs' },
    { running: true, column: 'In Progress jobs' },
  ])(
    'puts a recurring task with an attached worker and running=$running in $column',
    async ({ running, column }) => {
      fetchJobsContextMock.mockResolvedValue({
        agents: [{ id: 'main', name: 'Main' }],
        cards: [],
        sessions: [makeJobSession({ status: 'active', running })],
        suspendedSessions: [],
      });
      fetchSchedulerMock.mockResolvedValue({
        proactiveQueue: { queued: 0, failed: 0, failedMessages: [] },
        jobs: [
          makeConfigJob({
            boardStatus: null,
            schedule: {
              kind: 'cron',
              at: null,
              everyMs: null,
              expr: '15 9 * * *',
              tz: 'Europe/Berlin',
            },
            nextRunAt: '2026-04-13T07:15:00.000Z',
            lastStatus: 'success',
            sessionId: 'scheduler:release-reminder',
          }),
        ],
      });

      renderJobsPage();

      const columnEl = await screen.findByRole('group', { name: column });
      expect(within(columnEl).getByText('Release Reminder')).toBeTruthy();
    },
  );

  it('opens the scheduler editor with SPA navigation', async () => {
    renderJobsPage();

    await waitFor(() => {
      expect(screen.getByText('Release Reminder')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Release Reminder'));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    expect(navigateMock).toHaveBeenCalledWith({
      to: '/admin/automation',
      search: { tab: 'schedules', jobId: 'release-reminder' },
    });
  });

  it('shows blocked sessions on the board and resumes them from the detail pane', async () => {
    fetchJobsContextMock.mockResolvedValue({
      agents: [{ id: 'main', name: 'Main' }],
      cards: [],
      sessions: [],
      suspendedSessions: [
        {
          sessionId: 'session-2fa',
          agentId: 'main',
          approvalId: 'approval-2fa',
          userId: 'operator-1',
          prompt: 'Enter the SMS verification code.',
          status: 'pending',
          modality: 'sms',
          expectedReturnKinds: ['code', 'declined', 'timeout'],
          context: {
            host: 'sap.example',
            pageTitle: 'Verify sign in',
            url: 'https://sap.example/login',
          },
          createdAt: '2026-04-12T18:40:00.000Z',
          expiresAt: '2026-04-12T18:50:00.000Z',
          blockedLabel: 'Blocked: sms',
        },
      ],
    });

    renderJobsPage();

    await waitFor(() => {
      expect(screen.getAllByText('Blocked: sms').length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByText('Blocked: sms')[0]);
    fireEvent.change(screen.getByLabelText('Code for session-2fa'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));

    await waitFor(() => {
      expect(resumeInteractiveEscalationMock).toHaveBeenCalledWith(
        'test-token',
        {
          sessionId: 'session-2fa',
          approvalId: 'approval-2fa',
          response: { kind: 'code', value: '123456' },
        },
      );
    });
  });

  it('shows dependency edges for job cards on the jobs board', async () => {
    fetchJobsContextMock.mockResolvedValue({
      agents: [{ id: 'main', name: 'Main' }],
      cards: [makeJobCard()],
      sessions: [],
      suspendedSessions: [],
    });
    fetchSchedulerMock.mockResolvedValue({
      proactiveQueue: { queued: 0, failed: 0, failedMessages: [] },
      jobs: [],
    });

    renderJobsPage();

    await waitFor(() => {
      expect(screen.getByText('Edge Blocked')).toBeTruthy();
    });
    expect(screen.getByText('Blocked')).toBeTruthy();
    expect(screen.getByText('Blocked by edge-blocker')).toBeTruthy();
    expect(screen.getByText('Related related-card')).toBeTruthy();

    fireEvent.click(screen.getByText('Edge Blocked'));

    await waitFor(() => {
      expect(screen.getByText('Dependencies')).toBeTruthy();
    });
    expect(screen.getAllByText('Blocked by edge-blocker').length).toBe(2);
    expect(screen.getAllByText('Related related-card').length).toBe(2);
  });
});
