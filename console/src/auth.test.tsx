import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './auth';

const mocks = vi.hoisted(() => ({
  validateToken: vi.fn(),
  fetchHealth: vi.fn(),
}));
vi.mock('./api/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  discardLegacyTokens: vi.fn(),
  fetchHealth: mocks.fetchHealth,
  validateToken: mocks.validateToken,
}));

function AuthStatus() {
  const auth = useAuth();
  return (
    <output>
      {auth.status}:{auth.gatewayStatus ? 'status' : 'none'}
    </output>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchHealth.mockResolvedValue({ webAuthConfigured: true });
});

it.each([
  [200, 'ready:status'],
  [403, 'ready:none'],
  [401, 'prompt:none'],
])('a status check answered %i leaves the console %s', async (code, shown) => {
  const { HttpResponseError } =
    await vi.importActual<typeof import('./api/client')>('./api/client');
  if (code === 200) {
    mocks.validateToken.mockResolvedValue({ status: 'ok', version: '0.0.0' });
  } else {
    mocks.validateToken.mockRejectedValue(new HttpResponseError('no', code));
  }

  render(
    <AuthProvider>
      <AuthStatus />
    </AuthProvider>,
  );

  expect(await screen.findByText(shown)).toBeTruthy();
});
