import { loginError } from '@idp/contracts';
import type { LoginError } from '@idp/contracts';
import { Navigate, useSearchParams } from 'react-router';

import { LOGIN_URL } from '../api/client.ts';
import { useAuth } from '../auth/AuthContext.tsx';

/** Fixed texts per error code: nothing from the URL is ever shown. */
export const LOGIN_ERROR_TEXT: Record<LoginError, string> = {
  not_member:
    "Your GitHub account isn't a member of the platform's organisation. Ask an org owner to invite you.",
  org_restricted:
    "The organisation hasn't approved this app yet. An org owner can allow it under the org's Settings → Third-party access.",
  denied: 'Sign-in was cancelled on GitHub.',
  expired: 'The sign-in took too long or was already used. Please try again.',
  failed: 'Sign-in with GitHub failed. Please try again.',
};

export function LoginPage() {
  const { state } = useAuth();
  const [params] = useSearchParams();
  if (state.status === 'signed_in') return <Navigate to="/" replace />;

  const parsed = loginError.safeParse(params.get('error'));
  const error = params.has('error')
    ? LOGIN_ERROR_TEXT[parsed.success ? parsed.data : 'failed']
    : null;

  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 px-4">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mb-6 flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-md bg-teal-700 text-sm font-bold text-white">
            ID
          </span>
          <h1 className="text-lg font-semibold">Node IDP</h1>
        </div>
        <p className="mb-6 text-sm text-slate-600">
          Sign in with your GitHub account. Members of the platform's organisation can use the IDP.
        </p>
        {error ? (
          <p role="alert" className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </p>
        ) : null}
        <a
          href={LOGIN_URL}
          className="block rounded-md bg-slate-900 px-4 py-2.5 text-center text-sm font-medium text-white hover:bg-slate-700"
        >
          Sign in with GitHub
        </a>
      </div>
    </main>
  );
}
