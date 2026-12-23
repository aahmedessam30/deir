// Who is using the app, and in which mode. Loaded once at start (and again after sign-in or sign-out):
//   GET /api/auth/status  -> { mode, needsSetup }   (local mode needs the token; 403 means it is missing)
//   GET /api/auth/me      -> { mode, user }          (server mode: 401 when signed out)
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode, useRef } from 'react';
import { ApiError, auth, currentToken, dropToken, errorMessage, UNAUTHORIZED_EVENT, type Mode, type Principal } from '../lib/api';
import { restartEvents } from '../lib/events';

export type AuthPhase =
  /** Checking. */
  | 'loading'
  /** Known: signed in (user set) or signed out (server mode, user null). */
  | 'ready'
  /** Local mode without a valid token: open the link "deir office" printed. */
  | 'needs-token'
  /** The office could not be reached or answered an error. */
  | 'error';

export interface AuthState {
  phase: AuthPhase;
  mode: Mode | null;
  needsSetup: boolean;
  user: Principal | null;
  /** On a phone paired with this computer's office: it looks and decides approvals, and changes little else. */
  phone: boolean;
  error: string | null;
  /** Check again (after signing in, or to retry). */
  refresh: () => Promise<void>;
  /** Server mode: end this session and go to the sign-in screen. */
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<AuthPhase>('loading');
  const [mode, setMode] = useState<Mode | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [user, setUser] = useState<Principal | null>(null);
  const [phone, setPhone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const refresh = useCallback(async () => {
    try {
      const status = await auth.status();
      setMode(status.mode);
      setNeedsSetup(status.needsSetup);
      try {
        const me = await auth.me();
        setUser(me.user);
        setPhone(me.phone === true);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) setUser(null);
        else throw e;
      }
      setError(null);
      setPhase('ready');
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) {
        // Local mode refuses without the per-run token (or with the token of an earlier run).
        if (currentToken()) dropToken();
        setMode('local');
        setUser(null);
        setPhase('needs-token');
        return;
      }
      setError(errorMessage(e));
      // Only the first check may replace the app with "Cannot reach the office". Once it is on screen, a
      // failed refresh (after a save, say) keeps the page; the next request shows its own error there.
      if (phaseRef.current !== 'ready') setPhase('error');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Any API call that gets 401 means the session ended (expired, revoked, password changed elsewhere).
  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  // A new principal gets a new event stream (the server filters events by what the user can read).
  useEffect(() => {
    restartEvents();
  }, [user?.id]);

  const signOut = useCallback(async () => {
    try {
      await auth.logout();
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthState>(() => ({ phase, mode, needsSetup, user, phone, error, refresh, signOut }), [phase, mode, needsSetup, user, phone, error, refresh, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** The signed-in principal (inside the app shell, where a user always exists). */
export function useUser(): Principal {
  const { user } = useAuth();
  if (!user) throw new Error('useUser needs a signed-in user');
  return user;
}
