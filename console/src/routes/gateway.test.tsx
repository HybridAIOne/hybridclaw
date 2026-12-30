import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test-utils';
import { GatewayPage } from './gateway';

const reloadGatewayMock = vi.fn();
const useAuthMock = vi.fn();
const useLiveEventsMock = vi.fn();

vi.mock('../api/client', () => ({
  reloadGateway: (...args: unknown[]) => reloadGatewayMock(...args),
}));

vi.mock('../auth', () => ({
  useAuth: () => useAuthMock(),
}));

vi.mock('../hooks/use-live-events', () => ({
  useLiveEvents: (...args: unknown[]) => useLiveEventsMock(...args),
}));

vi.mock('./tunnel-settings', () => ({
  TunnelSettings: () => <div>Public tunnel settings</div>,
}));

function makeStatus(overrides: Record<string, unknown> = {}) {
  return {
    status: 'ok' as const,
    webAuthConfigured: true,
    pid: 1234,
    version: '0.9.7',
    imageTag: null,
    uptime: 120,
    sessions: 3,
    activeContainers: 1,
    defaultModel: 'gpt-5',
    timestamp: '2026-04-09T12:00:00.000Z',
    lifecycle: {
      restartSupported: true,
      restartReason: null,
    },
    providerHealth: {},
    scheduler: { jobs: [] },
    sandbox: {
      mode: 'container' as const,
      activeSessions: 1,
      warning: null,
    },
    codex: {
      authenticated: true,
      source: 'browser-pkce' as const,
      accountId: 'acct',
      expiresAt: null,
      reloginRequired: false,
    },
    observability: {
      enabled: false,
      running: false,
      paused: false,
      reason: null,
      streamKey: null,
      lastCursor: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastError: null,
    },
    ...overrides,
  };
}

function renderGatewayPage(): void {
  renderWithProviders(<GatewayPage />);
}

describe('GatewayPage', () => {
  beforeEach(() => {
    reloadGatewayMock.mockReset();
    useAuthMock.mockReset();
    useLiveEventsMock.mockReset();

    useAuthMock.mockReturnValue({
      token: 'test-token',
      gatewayStatus: makeStatus(),
    });
    useLiveEventsMock.mockReturnValue({
      connection: 'open',
      overview: null,
      status: null,
      lastEventAt: Date.now(),
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows tunnel settings on the gateway page', () => {
    renderGatewayPage();

    expect(screen.getByText('Public tunnel settings')).toBeTruthy();
    expect(screen.queryByText('Provider health')).toBeNull();
  });

  it('opens a reload confirmation dialog and calls the reload endpoint', async () => {
    reloadGatewayMock.mockResolvedValue({
      status: 'ok',
      message: 'Gateway reloaded.',
    });

    renderGatewayPage();
    fireEvent.click(screen.getByRole('button', { name: 'Reload Gateway' }));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reload' }));

    await waitFor(() => {
      expect(reloadGatewayMock).toHaveBeenCalledWith('test-token');
    });
  });
});
