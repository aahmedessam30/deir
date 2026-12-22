// The frame around every signed-in screen: the sidebar (mark, navigation with the organization and
// project tree, live status, account menu) and a slim top bar (menu button on phones, search, theme).
import { Menu, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { useApi } from '../hooks/useApi';
import { useEvents } from '../hooks/useEvents';
import { org, workspace, type Company, type ProjectRow } from '../lib/api';
import { cn } from '../lib/cn';
import { paths } from '../lib/paths';
import { DeirLogo, LotusFrieze } from './brand';
import { Icon, type IconName } from './icons';
import { ThemeToggle } from './ThemeToggle';
import { CountBubble } from './ui/badge';
import { Button } from './ui/button';
import { UserMenu } from './UserMenu';
import { NameQuestion } from './NameQuestion';
import { LanguageToggle } from './LanguageToggle';
import { t } from '../lib/i18n';
import { useAuth } from '../auth/AuthProvider';
import { LaptopStatus } from './presence/LaptopStatus';
import { useTabNotifications } from '../pwa/useTabNotifications';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Which paths light the item up (default: the path and below). */
  match?: (pathname: string) => boolean;
  /** Show the organizations and projects under this item. */
  tree?: boolean;
  /** A count bubble (gold: things waiting on you). */
  count?: 'approvals';
  /** Needs server mode (people, sign-in, invites): left out in local mode, where it cannot work. */
  serverOnly?: boolean;
}

/** Fire on window after adding an organization or a project, so the sidebar tree reloads. */
export const WORKSPACE_CHANGED_EVENT = 'deir:workspace-changed';

interface ShellData {
  companies: Company[];
  standalone: ProjectRow[];
  pendingApprovals: number;
}

async function loadShell(): Promise<ShellData> {
  const [companies, projects, summary] = await Promise.all([org.list(), workspace.projects(), workspace.summary()]);
  return { companies, standalone: projects.projects.filter((p) => p.org === null), pendingApprovals: summary.approvals.pending };
}

export function AppShell({ nav }: { nav: NavItem[] }) {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const { data, reload } = useApi(loadShell, []);

  // Refresh counts and the tree when something happens, at most every two seconds.
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onEvent = useCallback(() => {
    if (pending.current) return;
    pending.current = setTimeout(() => {
      pending.current = null;
      reload();
    }, 2000);
  }, [reload]);
  const { status } = useEvents(onEvent);
  useTabNotifications();
  useEffect(() => () => {
    if (pending.current) clearTimeout(pending.current);
  }, []);
  // A screen that adds an organization or a project (no project event yet) asks for a fresh tree.
  useEffect(() => {
    window.addEventListener(WORKSPACE_CHANGED_EVENT, reload);
    return () => window.removeEventListener(WORKSPACE_CHANGED_EVENT, reload);
  }, [reload]);

  // Close the phone drawer on navigation.
  useEffect(() => setOpen(false), [location.pathname]);

  // The phone drawer: Escape closes it; focus goes to its close button and back to the menu button after.
  const menuButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setOpen(false);
      };
      window.addEventListener('keydown', onKey);
      wasOpen.current = true;
      return () => window.removeEventListener('keydown', onKey);
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      menuButton.current?.focus();
    }
  }, [open]);

  return (
    <div className="flex min-h-screen bg-bg text-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-50 focus:rounded-btn focus:bg-surface focus:px-3 focus:py-2">
        {t('Skip to content')}
      </a>
      <NameQuestion />
      {open ? <div className="fixed inset-0 z-30 bg-[rgba(15,17,21,0.45)] lg:hidden" onClick={() => setOpen(false)} aria-hidden="true" /> : null}
      <Sidebar nav={nav} data={data} live={status} open={open} onClose={() => setOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setOpen(true)} menuRef={menuButton} />
        <main id="main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col gap-6 px-4 pb-14 pt-6 outline-none sm:px-6 lg:px-10 lg:pt-7">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function TopBar({ onMenu, menuRef }: { onMenu: () => void; menuRef: RefObject<HTMLButtonElement | null> }) {
  return (
    <div className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-bg/95 px-4 backdrop-blur sm:px-6 lg:px-10">
      <Button ref={menuRef} variant="ghost" size="icon" className="lg:hidden" onClick={onMenu} aria-label={t('Open navigation')}>
        <Menu size={20} aria-hidden="true" />
      </Button>
      <Link to="/" className="flex items-center no-underline lg:hidden" aria-label={t('Deir home')}>
        <DeirLogo subtitle={false} />
      </Link>
      <label className="relative ms-auto hidden w-full max-w-[360px] sm:block lg:ms-0">
        <span className="sr-only">{t('Search')}</span>
        <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
        <input
          type="search"
          disabled
          placeholder={t('Search projects, features, agents (soon)')}
          className="h-9 w-full rounded-btn border border-line bg-subtle ps-9 pe-3 text-[13px] text-ink disabled:cursor-not-allowed"
        />
      </label>
      <div className="ms-auto flex items-center gap-1 sm:gap-2">
        <LaptopStatus />
        <LanguageToggle />
        <ThemeToggle />
      </div>
    </div>
  );
}

function Sidebar({
  nav,
  data,
  live,
  open,
  onClose,
}: {
  nav: NavItem[];
  data: ShellData | undefined;
  live: string;
  open: boolean;
  onClose: () => void;
}) {
  const { pathname } = useLocation();
  const { mode } = useAuth();
  const items = nav.filter((item) => !item.serverOnly || mode === 'server');
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) closeButton.current?.focus();
  }, [open]);
  return (
    <nav
      aria-label={t('Main')}
      className={cn(
        'fixed inset-y-0 start-0 z-40 flex w-[264px] max-w-[85vw] flex-col gap-[18px] overflow-y-auto border-e border-line bg-side px-3.5 py-5',
        'lg:sticky lg:top-0 lg:h-screen lg:w-[236px] lg:translate-x-0 lg:rtl:translate-x-0',
        // Closed on a phone: off screen and out of the tab order and the accessibility tree. Opening shows it at
        // once (focusable right away); closing keeps it visible while it slides out.
        open ? 'translate-x-0 transition-transform' : '-translate-x-full rtl:translate-x-full max-lg:invisible transition-[transform,visibility]',
      )}
    >
      <div className="flex items-center">
        <Link to="/" className="flex items-center px-2 py-1 no-underline">
          <DeirLogo />
        </Link>
        <Button ref={closeButton} variant="ghost" size="icon" className="ms-auto lg:hidden" onClick={onClose} aria-label={t('Close navigation')}>
          <X size={20} aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-col gap-0.5">
        {items.map((item) => {
          const active = item.match ? item.match(pathname) : pathname === item.to || pathname.startsWith(`${item.to}/`);
          return (
            <div key={item.to} className="flex flex-col">
              <NavLink
                to={item.to}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-10 items-center gap-2.5 rounded-btn px-2.5 text-sm no-underline',
                  active ? 'bg-active font-semibold text-ink hover:text-ink' : 'font-medium text-ink-2 hover:bg-band hover:text-ink',
                )}
              >
                <Icon name={item.icon} className={cn('flex-none', active && 'text-gold-ink')} />
                <span>{t(item.label)}</span>
                {item.count === 'approvals' ? <CountBubble count={data?.pendingApprovals ?? 0} /> : null}
              </NavLink>
              {item.tree && data ? <OrgTree data={data} pathname={pathname} /> : null}
            </div>
          );
        })}
      </div>
      <div className="mt-auto flex flex-col gap-3">
        <LiveStatus status={live} />
        <div className="-mx-3.5">
          <LotusFrieze />
        </div>
        <UserMenu />
      </div>
    </nav>
  );
}

function OrgTree({ data, pathname }: { data: ShellData; pathname: string }) {
  const sub = 'flex min-h-[30px] items-center gap-2 rounded-md pe-2.5 no-underline hover:bg-band';
  if (!data.companies.length && !data.standalone.length) return null;
  return (
    <div className="flex flex-col pb-1.5 pt-0.5">
      {data.companies.map((c) => {
        const orgPath = paths.org(c.id);
        const inside = pathname === orgPath || pathname.startsWith(`${orgPath}/`);
        return (
          <div key={c.id} className="flex flex-col">
            <NavLink to={orgPath} end className={({ isActive }) => cn(sub, 'ps-10 text-[13px]', isActive ? 'font-semibold text-ink' : 'text-muted hover:text-ink')}>
              <span className="truncate">{c.name || c.id}</span>
              {!inside && c.projects.length ? <span className="ms-auto text-xs text-muted">{c.projects.length}</span> : null}
            </NavLink>
            {inside
              ? c.projects.map((p) => (
                  <NavLink
                    key={p.id}
                    to={paths.project(c.id, p.id)}
                    className={({ isActive }) => cn(sub, 'ps-[54px] font-mono text-xs', isActive ? 'font-semibold text-ink' : 'text-muted hover:text-ink')}
                  >
                    <span className="truncate">{p.id}</span>
                  </NavLink>
                ))
              : null}
          </div>
        );
      })}
      {data.standalone.length ? (
        <div className="flex flex-col">
          <span className="flex min-h-[30px] items-center ps-10 text-[11px] uppercase tracking-[0.06em] text-muted">{t('Standalone')}</span>
          {data.standalone.map((p) => (
            <NavLink
              key={p.id}
              to={paths.project(null, p.id)}
              className={({ isActive }) => cn(sub, 'ps-[54px] font-mono text-xs', isActive ? 'font-semibold text-ink' : 'text-muted hover:text-ink')}
            >
              <span className="truncate">{p.id}</span>
            </NavLink>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function LiveStatus({ status }: { status: string }) {
  const open = status === 'open';
  return (
    <div className="flex items-center gap-2 px-1.5 text-xs text-muted" role="status">
      <span aria-hidden="true" className={cn('size-2 flex-none rounded-full', open ? 'live-dot bg-faience' : 'bg-faint')} />
      <span>{open ? t('Live updates on') : status === 'reconnecting' ? t('Reconnecting to live updates') : t('Connecting to live updates')}</span>
    </div>
  );
}
