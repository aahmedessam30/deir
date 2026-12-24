// Every route and the sidebar navigation, in one place. Screens live one per file in src/screens/ and
// are self-contained: a screen can be replaced without touching this one.
import { createBrowserRouter, Navigate, Outlet, useLocation } from 'react-router';
import { currentLocale, subscribeLocale } from './lib/i18n';
import { AuthProvider } from './auth/AuthProvider';
import { PublicOnly, RequireUser, ServerOnly } from './auth/guards';
import { AppShell, type NavItem } from './components/AppShell';
import { ComputerOnly } from './components/PhoneNote';
import { Toaster } from './components/ui/toaster';
import { lazy, Suspense, useSyncExternalStore, type ComponentType, type LazyExoticComponent } from 'react';
import Home from './screens/Home';
import NotFound from './screens/NotFound';
import RouteError from './screens/RouteError';
import { LoadingState } from './components/work/ui';

// Screens load on first visit, so the first page does not wait for every other one.
const AddOrganization = lazy(() => import('./screens/AddOrganization'));
const AddProject = lazy(() => import('./screens/AddProject'));
const Approvals = lazy(() => import('./screens/Approvals'));
const Budget = lazy(() => import('./screens/Budget'));
const Communications = lazy(() => import('./screens/Communications'));
const FeatureFlow = lazy(() => import('./screens/FeatureFlow'));
const FeaturePage = lazy(() => import('./screens/FeaturePage'));
const ForgotPassword = lazy(() => import('./screens/ForgotPassword'));
const Join = lazy(() => import('./screens/Join'));
const Login = lazy(() => import('./screens/Login'));
const Members = lazy(() => import('./screens/Members'));
const Office = lazy(() => import('./screens/Office'));
const Organization = lazy(() => import('./screens/Organization'));
const Profile = lazy(() => import('./screens/Profile'));
const Project = lazy(() => import('./screens/Project'));
const ResetPassword = lazy(() => import('./screens/ResetPassword'));
const Settings = lazy(() => import('./screens/Settings'));
const Share = lazy(() => import('./screens/Share'));
const SharePair = lazy(() => import('./screens/SharePair'));
const Setup = lazy(() => import('./screens/Setup'));
const Skills = lazy(() => import('./screens/Skills'));
const Team = lazy(() => import('./screens/Team'));
const Updates = lazy(() => import('./screens/Updates'));
const Work = lazy(() => import('./screens/Work'));

/** A lazy screen with a loading line while its code arrives. */
function page(Screen: LazyExoticComponent<ComponentType>) {
  return (
    <Suspense fallback={<LoadingState />}>
      <Screen />
    </Suspense>
  );
}

/**
 * The sidebar, in the mockups' order. "Organizations" is the home page and holds the tree of
 * organizations and projects; `match` says which paths light an item up.
 */
export const NAV: NavItem[] = [
  { to: '/', label: 'Organizations', icon: 'organizations', match: (p) => p === '/' || /^\/(orgs|projects)\/(?!new$)/.test(p), tree: true },
  { to: '/work', label: 'Work', icon: 'features' },
  { to: '/approvals', label: 'Approvals', icon: 'approvals', count: 'approvals' },
  { to: '/communications', label: 'Communications', icon: 'communications' },
  { to: '/office', label: 'Office', icon: 'office' },
  { to: '/budget', label: 'Budget', icon: 'budget' },
  { to: '/team', label: 'Team', icon: 'team' },
  { to: '/skills', label: 'Skills', icon: 'skills' },
  { to: '/members', label: 'Members', icon: 'members', serverOnly: true },
  { to: '/settings', label: 'Settings', icon: 'settings' },
];

/** The Work page was called Features: its old addresses lead to the same place, so shared links keep working. */
function FromFeatures() {
  const { pathname, search } = useLocation();
  return <Navigate replace to={`${pathname.replace(/^\/features/, '/work')}${search}`} />;
}

/**
 * The session survives a language switch: only the pages under it are drawn again in the new language
 * (texts come from t() at render time), so sign-in state, open streams and the auth check are kept.
 */
function Root() {
  const locale = useSyncExternalStore(subscribeLocale, currentLocale);
  return (
    <AuthProvider>
      <Outlet key={locale} />
      <Toaster />
    </AuthProvider>
  );
}

/** Build the router. Call after initToken(), so the router never sees the token in the URL. */
export function createRouter() {
  return createBrowserRouter([
    {
      element: <Root />,
      errorElement: <RouteError />,
      children: [
        // Server mode, signed out. Local mode has no sign-in: these send you home.
        { path: '/login', element: <PublicOnly>{page(Login)}</PublicOnly> },
        { path: '/setup', element: <PublicOnly>{page(Setup)}</PublicOnly> },
        { path: '/forgot', element: <PublicOnly allowSignedIn>{page(ForgotPassword)}</PublicOnly> },
        { path: '/reset', element: <PublicOnly allowSignedIn>{page(ResetPassword)}</PublicOnly> },
        { path: '/join', element: <PublicOnly allowSignedIn>{page(Join)}</PublicOnly> },
        // A phone opening the QR code of "deir share": not signed in yet, it pairs here.
        { path: '/pair', element: page(SharePair) },
        {
          element: (
            <RequireUser>
              <AppShell nav={NAV} />
            </RequireUser>
          ),
          children: [
            {
              // A screen that fails shows the error inside the shell, so the sidebar stays.
              errorElement: <RouteError />,
              children: [
            { path: '/', element: <Home /> },
            { path: '/orgs/new', element: <ComputerOnly>{page(AddOrganization)}</ComputerOnly> },
            { path: '/orgs/:org', element: page(Organization) },
            { path: '/orgs/:org/work', element: page(Organization) },
            { path: '/orgs/:org/projects/:project', element: page(Project) },
            // The project's Team and Settings tabs; any other last segment shows its Overview.
            { path: '/orgs/:org/projects/:project/:tab', element: page(Project) },
            { path: '/orgs/:org/projects/:project/features/:feature', element: page(FeatureFlow) },
            { path: '/projects/new', element: <ComputerOnly>{page(AddProject)}</ComputerOnly> },
            { path: '/projects/:project', element: page(Project) },
            { path: '/projects/:project/:tab', element: page(Project) },
            { path: '/projects/:project/features/:feature', element: page(FeatureFlow) },
            { path: '/work', element: page(Work) },
            { path: '/work/:org/:project/:feature', element: page(FeaturePage) },
            { path: '/work/:project/:feature', element: page(FeaturePage) },
            { path: '/features', element: <FromFeatures /> },
            { path: '/features/*', element: <FromFeatures /> },
            { path: '/approvals', element: page(Approvals) },
            { path: '/communications', element: page(Communications) },
            { path: '/communications/:thread', element: page(Communications) },
            { path: '/office', element: page(Office) },
            { path: '/budget', element: page(Budget) },
            { path: '/skills', element: page(Skills) },
            { path: '/team', element: page(Team) },
            { path: '/updates', element: <ComputerOnly>{page(Updates)}</ComputerOnly> },
            { path: '/members', element: <ServerOnly>{page(Members)}</ServerOnly> },
            { path: '/settings', element: page(Settings) },
            { path: '/share', element: page(Share) },
            { path: '/profile', element: page(Profile) },
            { path: '*', element: <NotFound /> },
              ],
            },
          ],
        },
      ],
    },
  ]);
}
