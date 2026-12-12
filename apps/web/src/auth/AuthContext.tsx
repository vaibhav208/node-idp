import { roleAtLeast } from '@idp/contracts';
import type { Role, User } from '@idp/contracts';
import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Navigate, Outlet } from 'react-router';

import { ApiError, getMe, logout } from '../api/client.ts';

export type AuthState =
  | { readonly status: 'loading' }
  | { readonly status: 'signed_out' }
  | { readonly status: 'signed_in'; readonly user: User }
  | { readonly status: 'error'; readonly message: string };

interface AuthValue {
  readonly state: AuthState;
  readonly signOut: () => Promise<void>;
  readonly retry: () => void;
}

const AuthContext = createContext<AuthValue | null>(null);

/** Asks the API who is signed in (GET /auth/me) once, and on retry. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    getMe(controller.signal).then(
      (user) => {
        setState(user ? { status: 'signed_in', user } : { status: 'signed_out' });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          message: error instanceof ApiError ? error.message : 'Could not check the session.',
        });
      },
    );
    return () => {
      controller.abort();
    };
  }, [attempt]);

  const signOut = useCallback(async () => {
    await logout();
    setState({ status: 'signed_out' });
  }, []);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  const value = useMemo(() => ({ state, signOut, retry }), [state, signOut, retry]);
  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthValue {
  const value = use(AuthContext);
  if (!value) throw new Error('useAuth needs an <AuthProvider>');
  return value;
}

/** The signed-in user. Only for components rendered inside <RequireAuth>. */
export function useUser(): User {
  const { state } = useAuth();
  if (state.status !== 'signed_in') throw new Error('useUser outside <RequireAuth>');
  return state.user;
}

/** Layout route: renders its children only for a signed-in user, else goes to /login. */
export function RequireAuth() {
  const { state, retry } = useAuth();
  switch (state.status) {
    case 'loading':
      return <p className="p-8 text-sm text-slate-500">Checking your session…</p>;
    case 'signed_out':
      return <Navigate to="/login" replace />;
    case 'error':
      return (
        <div className="p-8 text-sm">
          <p className="text-red-700">{state.message}</p>
          <button
            type="button"
            onClick={retry}
            className="mt-3 rounded-md border border-slate-300 px-3 py-1.5 hover:bg-slate-100"
          >
            Try again
          </button>
        </div>
      );
    case 'signed_in':
      return <Outlet />;
  }
}

/** Shows `children` only to users with at least `role`. The API enforces the same rule. */
export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const user = useUser();
  if (roleAtLeast(user.role, role)) return children;
  return (
    <div>
      <h1 className="text-2xl font-semibold">Not allowed</h1>
      <p className="mt-2 text-sm text-slate-600">This page needs the {role} role.</p>
    </div>
  );
}
