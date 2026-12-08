import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  AUTH_REQUIRED_EVENT,
  clearStoredToken,
  discardLegacyTokens,
  fetchHealth,
  HttpResponseError,
  logoutHostedSession,
  validateToken,
} from './api/client';
import type { GatewayStatus } from './api/types';
import { disableWebPush } from './lib/web-push';

type AuthState =
  | {
      status: 'checking';
      token: string;
      gatewayStatus: null;
      error: string | null;
    }
  | {
      status: 'ready';
      token: string;
      // Null for a scoped credential that may not read `/api/status`.
      gatewayStatus: GatewayStatus | null;
      error: null;
    }
  | {
      status: 'prompt';
      token: string;
      gatewayStatus: null;
      error: string | null;
    }
  | {
      status: 'error';
      token: string;
      gatewayStatus: GatewayStatus | null;
      error: string;
    };

export type AuthContextValue = AuthState & {
  login: (token: string) => Promise<void>;
  logout: () => void;
  retry: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

// A 403 still proves the credential: a scoped session or token without
// `status.read` is signed in but may not read gateway status (2026-12-04,
// invariants audit S5). Only a 401 sends the console back to the prompt.
async function checkCredential(token: string): Promise<GatewayStatus | null> {
  try {
    return await validateToken(token);
  } catch (error) {
    if (error instanceof HttpResponseError && error.status === 403) return null;
    throw error;
  }
}

export function AuthProvider(props: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    status: 'checking',
    token: '',
    gatewayStatus: null,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;
    const bootstrap = async (): Promise<void> => {
      discardLegacyTokens();
      try {
        const health = await fetchHealth();
        if (cancelled) return;

        try {
          const gatewayStatus = await checkCredential('');
          if (cancelled) return;
          setState({
            status: 'ready',
            token: '',
            gatewayStatus,
            error: null,
          });
          return;
        } catch {
          if (cancelled) return;
        }

        if (health.webAuthConfigured) {
          setState({
            status: 'prompt',
            token: '',
            gatewayStatus: null,
            error: null,
          });
        } else {
          setState({
            status: 'error',
            token: '',
            gatewayStatus: null,
            error:
              'This admin console is localhost-only unless WEB_API_TOKEN is configured.',
          });
        }
      } catch (error) {
        if (cancelled) return;
        setState({
          status: 'error',
          token: '',
          gatewayStatus: null,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onAuthRequired = (event: Event): void => {
      const detail =
        event instanceof CustomEvent &&
        event.detail &&
        typeof event.detail === 'object'
          ? (event.detail as { message?: unknown })
          : null;
      setState({
        status: 'prompt',
        token: '',
        gatewayStatus: null,
        error:
          typeof detail?.message === 'string'
            ? detail.message
            : 'API token required.',
      });
    };

    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    return () => {
      window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    };
  }, []);

  const login = useCallback(async (token: string): Promise<void> => {
    const trimmed = token.trim();
    if (!trimmed) {
      setState({
        status: 'prompt',
        token: '',
        gatewayStatus: null,
        error: 'Enter a WEB_API_TOKEN to continue.',
      });
      return;
    }

    setState({
      status: 'checking',
      token: trimmed,
      gatewayStatus: null,
      error: null,
    });

    try {
      const gatewayStatus = await checkCredential(trimmed);
      setState({
        status: 'ready',
        token: trimmed,
        gatewayStatus,
        error: null,
      });
    } catch (error) {
      clearStoredToken();
      setState({
        status: 'prompt',
        token: '',
        gatewayStatus: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  const logout = useCallback((): void => {
    void disableWebPush(state.token).catch(() => {});
    const endSession = state.token
      ? Promise.resolve({ signedOut: false })
      : logoutHostedSession();
    void endSession
      .then(({ signedOut }) => {
        try {
          localStorage.removeItem('hybridclaw.notifications.enabled');
        } catch {}
        clearStoredToken();
        setState((prev) => {
          if (signedOut) {
            return {
              status: 'error',
              token: '',
              gatewayStatus: null,
              error: 'Signed out. Refresh to sign in again.',
            };
          }
          if (prev.gatewayStatus?.webAuthConfigured) {
            return {
              status: 'prompt',
              token: '',
              gatewayStatus: null,
              error: null,
            };
          }
          if (prev.gatewayStatus) {
            return {
              status: 'ready',
              token: '',
              gatewayStatus: prev.gatewayStatus,
              error: null,
            };
          }
          return {
            status: 'checking',
            token: '',
            gatewayStatus: null,
            error: null,
          };
        });
      })
      .catch((error: unknown) => {
        setState({
          status: 'error',
          token: '',
          gatewayStatus: null,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }, [state.token]);

  const retry = useCallback(async (): Promise<void> => {
    window.location.reload();
  }, []);

  const value: AuthContextValue = useMemo(
    () => ({ ...state, login, logout, retry }),
    [state, login, logout, retry],
  );

  return (
    <AuthContext.Provider value={value}>{props.children}</AuthContext.Provider>
  );
}

export function isAuthReadyForApi(auth: AuthContextValue): boolean {
  return auth.status === 'ready';
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return context;
}
