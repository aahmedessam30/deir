import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { DeirMark } from '../components/brand';
import { Button } from '../components/ui/button';
import { useAuth } from './AuthProvider';
import { t } from '../lib/i18n';

/** Full-page message used while checking, without a token, or when the office cannot be reached. */
function Notice({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-bg p-6">
      <div className="flex w-full max-w-[440px] flex-col gap-4">
        <DeirMark size={40} />
        <h1 className="m-0 font-display text-[34px] leading-10">{title}</h1>
        {children ? <div className="flex flex-col gap-3 text-muted">{children}</div> : null}
        {action}
      </div>
    </main>
  );
}

function AuthGate({ children }: { children: ReactNode }) {
  const { phase, error, refresh } = useAuth();
  if (phase === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg" aria-busy="true">
        <DeirMark size={40} className="opacity-60" />
        <span className="sr-only">{t('Loading')}</span>
      </main>
    );
  }
  if (phase === 'needs-token') {
    return (
      <Notice title={t('Open the office link')}>
        <p className="m-0">
          {t('This Deir office runs in local mode. Run this in a terminal to sign this browser in once:')}{' '}
          <code className="rounded-md bg-band px-1.5 py-0.5 text-[13px]" dir="ltr">
            deir office
          </code>
        </p>
        <p className="m-0">{t('It opens the office with its token one time; after that this browser stays signed in, also after restarts.')}</p>
      </Notice>
    );
  }
  if (phase === 'error') {
    return (
      <Notice
        title={t('Cannot reach the office')}
        action={
          <div>
            <Button variant="primary" onClick={() => void refresh()}>
              {t('Try again')}
            </Button>
          </div>
        }
      >
        <p className="m-0">{error}</p>
      </Notice>
    );
  }
  return <>{children}</>;
}

/** The app itself: needs a signed-in user (local mode always has one). */
export function RequireUser({ children }: { children: ReactNode }) {
  const { phase, user, needsSetup } = useAuth();
  const location = useLocation();
  if (phase === 'ready' && !user) {
    return <Navigate to={needsSetup ? '/setup' : '/login'} replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return <AuthGate>{children}</AuthGate>;
}

/**
 * A screen that needs server mode (Team: people, invites, roles). Local mode has one person and no sign-in,
 * so the screen could not work there: the address sends you home, and the sidebar leaves it out.
 */
export function ServerOnly({ children }: { children: ReactNode }) {
  const { phase, mode } = useAuth();
  if (phase === 'ready' && mode !== 'server') return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** Sign-in, setup, forgot and reset: server mode only, and only while signed out. */
export function PublicOnly({ children, allowSignedIn = false }: { children: ReactNode; allowSignedIn?: boolean }) {
  const { phase, mode, user } = useAuth();
  if (phase === 'ready' && (mode === 'local' || (user && !allowSignedIn))) return <Navigate to="/" replace />;
  return <AuthGate>{children}</AuthGate>;
}
