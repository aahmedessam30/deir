// Office (mockups: Office.dc.html, OfficeDark.dc.html; the approved floor: deir-design/office-page).
// The selected project's agents at their desks, room by room, in 3D (three.js r128, a lazy chunk) or 2D.
// Real events from /api/events drive the floor (see office/live.ts); with no activity the floor is calm.
// "Demo" runs the prototype's simulated script on its own sample floor, clearly labelled.
import { ScrollBox, ShowMore, STEP, useStepped } from '../components/ui/scroll';
import { Maximize2, Minimize2, Pause, Play, Power, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useUser } from '../auth/AuthProvider';
import { PageHeader } from '../components/PageHeader';
import { cardOfLock, LockCard, markOf, sessionLabel, SessionsBoard, SessionTabs, sessionWhat, SyncedLocks, useSessionBoard, type SessionCard } from '../components/sessions/sessions';
import { Badge, CountBubble } from '../components/ui/badge';
import { Button, ButtonLink } from '../components/ui/button';
import { Input, Label, Select } from '../components/ui/input';
import { useApi } from '../hooks/useApi';
import { useEvents } from '../hooks/useEvents';
import { useTheme } from '../hooks/useTheme';
import { api, errorMessage, type ProjectRow } from '../lib/api';
import { cn } from '../lib/cn';
import type { DeirStreamEvent } from '../lib/events';
import { formatNumber, intlLocale, t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import type { OfficeClosedRoom, OfficeEngine, OfficeFeedItem, OfficeNeed, OfficeSelection, OfficeState, OfficeTagRow, OfficeView } from '../office/index';
import { agentSessions, eventToOffice, pendingAsks, sessionHolds, sessionTags, sessionWorkers, type OfficeEvent, type Roster, type SessionTag } from '../office/live';
import { DEMO_PLAN, meLabel, planFromRoster, type OfficePlan, type OfficeStatus, type RosterDepartment } from '../office/plan';
import { approvalKindLabel } from '../components/work/ui';
import { Segmented } from '../components/ui/segmented';
import { ApprovalActions } from '../components/work/ApprovalActions';
import { workApi, type Approval, type SyncedSource } from '../components/work/api';

/** GET /api/office (apps/server/src/modules/office). */
interface OfficeData {
  org: string | null;
  project: { id: string; name: string };
  company: { id: string; name: string } | null;
  cloned: boolean;
  /** On a server: a project shown from what linked laptops synced. */
  synced?: SyncedSource | null;
  /** You may switch the project's departments on or off (a project on this machine). */
  can_staff?: boolean;
  departments: { id: string; name: string; agents: (RosterDepartment['agents'][number] & { enabled: boolean })[] }[];
  approvals: PendingApproval[];
  recent: OfficeEvent[];
}

interface PendingApproval {
  id: string;
  kind: string;
  title: string;
  feature?: string | null;
  requested_by: string;
  requested_at: string;
  canDecide: boolean;
  company?: string | null;
  project?: string;
}

/** English; translated with t() where shown. */
const STATUS_LABEL: Record<OfficeStatus, string> = { working: 'Working', done: 'Done', idle: 'Idle', waiting: 'Waits on you', blocked: 'Blocked', failed: 'Failed', off: 'Off' };
const STATUS_DOT: Record<OfficeStatus, string> = { working: 'bg-faience', done: 'bg-malachite', idle: 'bg-muted', waiting: 'bg-gold', blocked: 'bg-ochre', failed: 'bg-ochre', off: 'bg-line-strong' };
const LEGEND: OfficeStatus[] = ['working', 'done', 'idle', 'waiting', 'blocked', 'failed', 'off'];
/** How many live lines the feed keeps (it renders 50 at a time, in its own scroll box). */
const FEED_MAX = 500;

const keyOf = (org: string | null, project: string) => `${org ?? ''}::${project}`;

function useReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

type FsDocument = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void>; webkitFullscreenEnabled?: boolean };
type FsElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };

const fullscreenElement = () => (document as FsDocument).fullscreenElement ?? (document as FsDocument).webkitFullscreenElement ?? null;

/** The Fullscreen API (with Safari's prefix) on one element; Esc leaves it natively. */
function useFullscreen(ref: RefObject<HTMLElement | null>) {
  const doc = document as FsDocument;
  const [on, setOn] = useState(false);
  const supported = !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
  useEffect(() => {
    const sync = () => setOn(!!ref.current && fullscreenElement() === ref.current);
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, [ref]);
  const toggle = useCallback(() => {
    const el = ref.current as FsElement | null;
    if (!el) return;
    const d = document as FsDocument;
    const p = fullscreenElement() ? (d.exitFullscreen ? d.exitFullscreen() : d.webkitExitFullscreen?.()) : el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen?.();
    p?.catch(() => undefined);
  }, [ref]);
  return { on, toggle, supported };
}

export default function Office() {
  const user = useUser();
  const { theme } = useTheme();
  const reduced = useReducedMotion();
  const [params, setParams] = useSearchParams();
  const projects = useApi(() => api<{ projects: ProjectRow[] }>('/api/projects'), []);
  const list = useMemo(() => projects.data?.projects ?? [], [projects.data]);
  const wantedOrg = params.get('org') || null;
  const wanted = params.get('project');
  const selected = useMemo(() => {
    if (!list.length) return null;
    return list.find((p) => p.id === wanted && (p.org ?? null) === wantedOrg) ?? list.find((p) => p.id === wanted) ?? list.find((p) => p.cloned) ?? list[0]!;
  }, [list, wanted, wantedOrg]);
  const selOrg = selected ? selected.org ?? null : null;
  const selProject = selected?.id ?? '';
  const selKey = selected ? keyOf(selOrg, selProject) : '';

  const office = useApi<OfficeData>(
    selected ? () => api<OfficeData>(`/api/office?org=${encodeURIComponent(selOrg ?? '')}&project=${encodeURIComponent(selProject)}`) : null,
    [selKey],
  );
  const data = office.data && keyOf(office.data.org, office.data.project.id) === selKey ? office.data : undefined;

  const [demo, setDemo] = useState(false);
  const me = meLabel(user.name);
  // Sessions: the tabs over the floor and the board. A session is a context, not a person: the agents working
  // in it light up at their own desks (office/live.ts), and nobody on the floor is named after it.
  const board = useSessionBoard(selOrg, selected && !demo ? selProject : null);
  const openCards = useMemo(() => (demo ? [] : board.data?.cards ?? []), [demo, board.data]);
  // The floor is rebuilt when the project or its roster (rooms, people) changes; the statuses it opens with
  // come from that load, and live events take over from there.
  const rosterKey = data ? selKey + JSON.stringify(data.departments.map((d) => [d.id, d.name, d.agents.map((a) => [a.id, a.name, a.enabled])])) : '';
  const plan: OfficePlan | null = useMemo(() => {
    if (demo) return me === t('You') ? DEMO_PLAN : { ...DEMO_PLAN, meName: me };
    return data && rosterKey ? planFromRoster(data.departments, me) : null;
  }, [demo, rosterKey, me]); // data is read through rosterKey on purpose
  const roster: Roster = useMemo(() => new Map((data?.departments ?? []).flatMap((d) => d.agents.map((a) => [a.id, { name: a.name }] as const))), [data]);
  // Each session's main role: who hands a sub-agent its task.
  const mainsKey = openCards.map((c) => `${c.id}:${c.role}`).join(',');
  const mains = useMemo(() => new Map(openCards.map((c) => [c.id, c.role])), [mainsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- the engine ----------
  const hostRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<OfficeEngine | null>(null);
  const [engineId, setEngineId] = useState(0);
  const [state, setState] = useState<OfficeState | null>(null);
  const [engineNeeds, setEngineNeeds] = useState<OfficeNeed[]>([]);
  const [feed, setFeed] = useState<OfficeFeedItem[]>([]);
  const [view, setView] = useState<OfficeView>('3d');
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [closedRooms, setClosedRooms] = useState<OfficeClosedRoom[]>([]);
  const [selection, setSelection] = useState<OfficeSelection | null>(null);
  const [tagRows, setTagRows] = useState<OfficeTagRow[]>([]);
  const [flashNeed, setFlashNeed] = useState<string | null>(null);
  // The orange mark over someone waiting on you: bring that approval into view in Needs you, focused.
  const openApproval = useCallback((id: string) => {
    const el = document.getElementById(`need-${id}`);
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: now.current.reduced ? 'auto' : 'smooth' });
      el.focus({ preventScroll: true });
    }
    setFlashNeed(id);
    window.setTimeout(() => setFlashNeed((f) => (f === id ? null : f)), 2400);
  }, []);
  const [enabling, setEnabling] = useState<string | null>(null);
  const [staffError, setStaffError] = useState<string | null>(null);
  const feedSeq = useRef(0);
  const pushFeed = useCallback((items: OfficeFeedItem[]) => setFeed((f) => [...items, ...f].slice(0, FEED_MAX)), []);
  const now = useRef({ theme, reduced, view, paused, speed });
  now.current = { theme, reduced, view, paused, speed };

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !plan) return;
    let engine: OfficeEngine | null = null;
    let gone = false;
    setFeed([]);
    setEngineNeeds([]);
    setState(null);
    setLoadError(null);
    setClosedRooms([]);
    setSelection(null);
    setTagRows([]);
    // The engine and three.js load on demand, so other screens never download them.
    import('../office/index').then(
      ({ createOfficeEngine }) => {
        if (gone) return;
        const n = now.current;
        engine = createOfficeEngine({
          host,
          plan,
          demo,
          theme: n.theme,
          reduced: n.reduced,
          view: n.view,
          loadThree: () => import('three'),
          on: {
            state: (s) => setState(s),
            needs: (list) => setEngineNeeds(list),
            feed: (item) => {
              if (demo) pushFeed([item]);
            },
            closed: (rooms) => setClosedRooms(rooms),
            select: (s) => setSelection(s),
            approval: (id) => openApproval(id),
            tags: (rows) => setTagRows(rows),
          },
        });
        engine.setPaused(n.paused);
        engine.setSpeed(n.speed);
        engineRef.current = engine;
        setState(engine.state);
        setEngineNeeds(engine.needs());
        setEngineId((i) => i + 1);
      },
      (e: unknown) => setLoadError(t('The office could not load: {error}', { error: errorMessage(e) })),
    );
    return () => {
      gone = true;
      engine?.destroy();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [plan, demo, pushFeed, openApproval]);

  useEffect(() => engineRef.current?.setTheme(theme), [theme]);
  useEffect(() => engineRef.current?.setReduced(reduced), [reduced]);
  useEffect(() => engineRef.current?.setView(view), [view]);
  useEffect(() => engineRef.current?.setPaused(paused), [paused]);
  useEffect(() => engineRef.current?.setSpeed(speed), [speed]);
  useEffect(() => {
    if (state?.failed3 && view === '3d') setView('2d');
  }, [state?.failed3, view]);

  // ---------- sessions: the tabs over the floor and the board ----------
  // A tab follows one session: the agents working in it in full, everyone else faded but still working, and
  // the feed and Needs you narrowed to it. The tab is a view filter: no session stops or waits because of it.
  const [boardOpen, setBoardOpen] = useState(false);
  const [follow, setFollow] = useState('all');
  useEffect(() => setFollow('all'), [selKey, demo]);
  const followed: SessionCard | null = openCards.find((c) => c.id === follow) ?? null;
  useEffect(() => {
    if (follow !== 'all' && board.data && !followed) setFollow('all');
  }, [follow, board.data, followed]);
  // A link (from the search) can name a session to follow (?session=) or an agent to show (?agent=). Each is
  // applied once it is on the floor, then dropped from the address.
  const wantSession = params.get('session');
  const wantAgent = params.get('agent');
  const dropParam = useCallback(
    (key: string) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          next.delete(key);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  useEffect(() => {
    if (!wantSession || !openCards.some((c) => c.id === wantSession)) return;
    setFollow(wantSession);
    dropParam('session');
  }, [wantSession, openCards, dropParam]);
  useEffect(() => {
    if (!wantAgent || !data || !engineRef.current || !roster.has(wantAgent)) return;
    engineRef.current.select(wantAgent);
    dropParam('agent');
  }, [wantAgent, data, engineId, roster, dropParam]);
  // A session's people on the floor: whoever works in it now (its main role, its running sub-agents), else
  // the role its main thread runs as, so a quiet session still shows whose it is.
  const peopleOf = (c: SessionCard) => {
    const w = sessionWorkers(c);
    return w.length ? w : [c.role];
  };
  const focusKey = followed ? peopleOf(followed).join(',') : '';
  useEffect(() => engineRef.current?.setFocus(followed ? peopleOf(followed) : null), [focusKey, engineId]); // eslint-disable-line react-hooks/exhaustive-deps
  // All sessions: under each agent at work, the short names of the sessions it works in (two, then "+N").
  const tagsByAgent = useMemo(() => {
    const out = new Map<string, SessionTag[]>();
    if (demo || followed) return out;
    for (const [role, cards] of agentSessions(openCards)) if (roster.has(role)) out.set(role, sessionTags(cards));
    return out;
  }, [demo, followed, openCards, roster]);
  const tagsKey = JSON.stringify([...tagsByAgent].map(([id, list]) => [id, list.map((x) => x.text)]));
  useEffect(() => engineRef.current?.setTags(Object.fromEntries([...tagsByAgent].map(([id, list]) => [id, list.map((x) => x.text)]))), [tagsKey, engineId]); // eslint-disable-line react-hooks/exhaustive-deps
  // The heavy lock on the floor: the holding session's agents glow in its color, the waiting ones are dimmed.
  const heavy = demo ? null : board.data?.heavy ?? null;
  const heavyFloor = useMemo(() => {
    if (!heavy || (!heavy.holder && !heavy.waiting.length)) return null;
    const hi = heavy.holder && !heavy.holder.stale ? cardOfLock(openCards, heavy.holder) : -1;
    const waiting = heavy.waiting.map((w) => cardOfLock(openCards, w)).filter((i) => i >= 0 && i !== hi).flatMap((i) => peopleOf(openCards[i]!));
    const holder = hi >= 0 ? peopleOf(openCards[hi]!) : [];
    return holder.length || waiting.length ? { holder, color: hi >= 0 ? markOf(hi).color : '#C9A227', waiting } : null;
  }, [heavy, openCards]);
  // Live sessions keep their desks busy on the floor, as the tabs count them (office/live.ts: sessionHolds).
  const holds = useMemo(() => (demo ? null : sessionHolds(openCards, roster)), [demo, openCards, roster]);
  const holdsKey = holds ? JSON.stringify(holds) : '';
  useEffect(() => engineRef.current?.setHeld(holds), [holdsKey, engineId]); // eslint-disable-line react-hooks/exhaustive-deps
  const workingSessions = openCards.filter((c) => c.status === 'working' && c.live).length;
  const labelOf = useMemo(() => new Map([...(board.data?.cards ?? []), ...(board.data?.finished ?? [])].map((c) => [c.id, sessionLabel(c)])), [board.data]);
  const heavyKey = heavyFloor ? JSON.stringify(heavyFloor) : '';
  useEffect(() => engineRef.current?.setHeavy(heavyFloor), [heavyKey, engineId]); // eslint-disable-line react-hooks/exhaustive-deps
  const boardTimer = useRef<number | null>(null);
  const reloadBoard = board.reload;
  const reloadBoardSoon = useCallback(() => {
    if (boardTimer.current) window.clearTimeout(boardTimer.current);
    boardTimer.current = window.setTimeout(() => void reloadBoard(), 800);
  }, [reloadBoard]);
  useEffect(() => () => {
    if (boardTimer.current) window.clearTimeout(boardTimer.current);
  }, []);
  const inSession = (f: { session?: string; feature?: string }) =>
    !followed || (f.session ? f.session === followed.id : !!followed.feature && f.feature === followed.feature);

  // ---------- live data: pending approvals, the feed, and events ----------
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  useEffect(() => setApprovals(data?.approvals ?? []), [data]);
  const reloadApprovals = useCallback(async () => {
    if (!selKey) return;
    try {
      const all = await api<PendingApproval[]>('/api/approvals?status=pending');
      setApprovals(all.filter((a) => a.project === selProject && (a.company ?? null) === selOrg));
    } catch {
      // keep the list; the next event tries again
    }
  }, [selKey, selProject, selOrg]);

  // The feed opens with the project's recent events (newest first), once its floor is up.
  useEffect(() => {
    if (demo || !data || !engineId) return;
    const lines = data.recent.flatMap((e) => {
      const f = eventToOffice(e, roster, mains).feed;
      return f ? [{ ...f, to: f.to ?? null, id: `r${++feedSeq.current}`, ...(e.session ? { session: e.session } : {}), ...(e.feature ? { feature: e.feature } : {}) }] : [];
    });
    setFeed(lines.slice(0, FEED_MAX));
  }, [data, demo, engineId, roster]); // eslint-disable-line react-hooks/exhaustive-deps -- mains only names who hands a task over

  // Who waits at your desk: every pending approval (already there at load), and nobody whose approval is gone.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || demo || !data) return;
    for (const a of pendingAsks(approvals, roster)) engine.apply(a);
    const ids = new Set(approvals.map((a) => a.id));
    for (const n of engine.needs()) if (!ids.has(n.id)) engine.apply({ t: 'resolve', id: n.id, decision: 'approved' });
  }, [approvals, roster, demo, data, engineId]);

  const onEvent = useCallback(
    (e: DeirStreamEvent) => {
      if (!selKey || demo || e.project !== selProject || (e.company ?? null) !== selOrg) return;
      const m = eventToOffice(e, roster, mains);
      for (const a of m.actions) engineRef.current?.apply(a);
      if (m.feed) pushFeed([{ ...m.feed, to: m.feed.to ?? null, id: `e${++feedSeq.current}`, ...(e.session ? { session: e.session } : {}), ...(e.feature ? { feature: e.feature } : {}) }]);
      if (m.approvals) void reloadApprovals();
      // Someone switched a department or an agent on or off: the floor redraws with the new roster.
      if (e.type === 'project.staff_changed') office.reload();
      if (e.type.startsWith('session.') || e.type.startsWith('heavy.') || e.type.startsWith('agent.') || e.type.startsWith('approval') || e.type === 'handoff') reloadBoardSoon();
    },
    [selKey, selProject, selOrg, demo, roster, mains, pushFeed, reloadApprovals, reloadBoardSoon, office.reload],
  );
  const { status: stream } = useEvents(onEvent);

  // ---------- decisions ----------
  const [replyOpen, setReplyOpen] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  // The shared approve / request-changes buttons decide it; the floor shows the outcome at once.
  const decided = (a: Approval) => {
    engineRef.current?.apply({ t: 'resolve', id: a.id, decision: a.status === 'approved' ? 'approved' : 'rejected' });
    setApprovals((l) => l.filter((x) => x.id !== a.id));
    void reloadApprovals();
  };

  const fs = useFullscreen(areaRef);
  const counts = state?.counts;
  const nameOf = (role: string) => roster.get(role)?.name ?? role;
  const shownApprovals = followed ? approvals.filter((a) => (followed.feature ? a.feature === followed.feature : !a.feature)) : approvals;
  const otherNeeds = approvals.length - shownApprovals.length;
  const shownFeed = followed ? feed.filter(inSession) : feed;
  const feedStep = useStepped(shownFeed, STEP, followed?.id);
  const needCount = demo ? engineNeeds.length : shownApprovals.length;
  const pill = demo
    ? { tone: 'action' as const, text: paused ? t('Demo, paused') : t('Demo') }
    : paused
      ? { tone: 'neutral' as const, text: t('Paused') }
      : stream === 'open'
        ? { tone: 'live' as const, text: t('Live') }
        : { tone: 'neutral' as const, text: stream === 'reconnecting' ? t('Reconnecting') : t('Connecting') };

  const crumbs: { label: string; to?: string }[] = [{ label: t('Organizations'), to: paths.home() }];
  if (selected && !demo) {
    if (selected.org) crumbs.push({ label: selected.org_name ?? selected.org, to: paths.org(selected.org) });
    crumbs.push({ label: selected.name ?? selected.id, to: paths.project(selOrg, selected.id) });
  }
  crumbs.push({ label: t('Office') });

  return (
    <>
      <PageHeader
        title={t('Office')}
        crumbs={crumbs}
        description={t('Your agents at their desks, room by room. Watch handoffs walk down the corridor and see who waits on you.')}
      />
      <div ref={areaRef} data-fullscreen={fs.on ? 'true' : 'false'} className={cn('flex min-w-0 flex-col gap-3', fs.on && 'h-full overflow-auto bg-bg p-4')}>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Label htmlFor="office-project" className="whitespace-nowrap">{t('Project')}</Label>
            <Select
              id="office-project"
              className="h-9 w-auto max-w-[280px]"
              value={selKey}
              disabled={!list.length || demo}
              onChange={(e) => {
                const p = list.find((x) => keyOf(x.org ?? null, x.id) === e.target.value);
                if (p) setParams(p.org ? { org: p.org, project: p.id } : { project: p.id }, { replace: true });
              }}
            >
              {!list.length ? <option value="">{t('No projects yet')}</option> : null}
              {list.map((p) => (
                <option key={keyOf(p.org ?? null, p.id)} value={keyOf(p.org ?? null, p.id)}>
                  {`${p.org_name ?? p.org ?? t('Standalone')} / ${p.name ?? p.id}`}
                </option>
              ))}
            </Select>
          </div>
          <Segmented
            label={t('View')}
            value={view}
            options={[
              { value: '3d', label: '3D', ...(state?.failed3 ? { title: t('3D is not available in this browser') } : {}) },
              { value: '2d', label: '2D' },
            ]}
            onChange={setView}
            disabled={(v) => v === '3d' && !!state?.failed3}
          />
          <Badge tone={pill.tone} dot>{pill.text}</Badge>
          <Button size="sm" onClick={() => setPaused((p) => !p)} aria-label={paused ? t('Play the office') : t('Pause the office')}>
            {paused ? <Play className="size-4" aria-hidden="true" /> : <Pause className="size-4" aria-hidden="true" />}
            {paused ? t('Play') : t('Pause')}
          </Button>
          <Segmented label={t('Speed')} value={speed} options={[{ value: 1, label: '1x' }, { value: 2, label: '2x' }]} onChange={setSpeed} />
          <Button size="sm" onClick={() => engineRef.current?.resetView(false)} disabled={!plan}>
            <RotateCcw className="size-4" aria-hidden="true" />
            {t('Reset view')}
          </Button>
          <Button
            size="sm"
            variant={demo ? 'primary' : 'secondary'}
            aria-pressed={demo}
            onClick={() => setDemo((d) => !d)}
            title={t('A simulated day on a sample floor, to see the office move before your agents do')}
          >
            {demo ? t('Demo on: simulated') : t('Demo')}
          </Button>
          {fs.supported ? (
            <Button size="sm" className="ms-auto" onClick={fs.toggle} aria-pressed={fs.on}>
              {fs.on ? <Minimize2 className="size-4" aria-hidden="true" /> : <Maximize2 className="size-4" aria-hidden="true" />}
              {fs.on ? t('Exit full screen') : t('Full screen')}
            </Button>
          ) : null}
        </div>

        {!demo && selected && board.data?.synced ? (
          <SyncedLocks locks={(board.data.locks ?? []).filter((l) => l.holder || l.waiting)} cards={openCards} />
        ) : heavy && (heavy.holder || heavy.waiting.length) && selected ? (
          <LockCard heavy={heavy} cards={openCards} canManage={!!board.data?.canManage} org={selOrg} project={selProject} onChanged={() => void board.reload()} />
        ) : null}

        <div className={cn('grid min-h-0 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]', fs.on && 'flex-1')}>
          <section aria-label={t('Office floor')} className="flex min-w-0 flex-col overflow-hidden rounded-card border border-line bg-surface shadow-card">
            {!demo && selected ? (
              <div className="bg-surface px-3 pt-2">
                <SessionTabs cards={openCards} selected={followed ? followed.id : 'all'} onSelect={setFollow} onOpenBoard={() => setBoardOpen(true)} heavy={board.data?.heavy ?? null} />
                {followed ? (
                  <div role="status" className="flex flex-wrap items-center gap-2 py-2 text-[13px] text-muted">
                    <span>
                      {t('Following {session}: {title}. The other sessions keep running, shown faded.', { session: sessionLabel(followed), title: sessionWhat(followed) })}
                    </span>
                    <Button size="sm" onClick={() => setFollow('all')}>{t('Show all sessions')}</Button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {/* The floor takes the card's spare height, so the legend stays at the bottom when the Activity column
                is taller (the grid row stretches the card); when it is shorter, the floor keeps its minimum. */}
            <div className={cn('relative flex-1 overflow-hidden bg-[#EEF1F4] dark:bg-bg', fs.on ? 'min-h-[420px]' : 'min-h-[max(420px,62vh)]')}>
              {/* The floor is drawn left to right in both languages. */}
              <div ref={hostRef} dir="ltr" className="absolute inset-0" />
              {/* A closed room's button: switch its department on for this project (the floor then redraws). */}
              {!demo && data?.can_staff
                ? closedRooms.map((r) => {
                    const dept = data.departments.find((d) => d.id === r.id);
                    if (!dept) return null;
                    const small = r.w < 110; // zoomed out: an icon, so neighbouring closed rooms keep apart
                    return (
                      <Button
                        key={r.id}
                        size="sm"
                        variant={theme === 'light' ? 'secondary' : undefined}
                        className={cn('absolute -translate-x-1/2 -translate-y-1/2 shadow-sm', theme === 'light' && 'h-7 px-2.5 text-xs opacity-90', small && (theme === 'light' ? 'size-7 px-0' : 'size-9 px-0'))}
                        style={{ left: r.x, top: r.y }}
                        disabled={enabling !== null}
                        aria-label={t('Enable {team}', { team: t(dept.name) })}
                        onClick={() => {
                          setEnabling(r.id);
                          setStaffError(null);
                          workApi
                            .setDepartment(selOrg, selProject, r.id, true)
                            .then(() => office.reload(), (e: unknown) => setStaffError(errorMessage(e)))
                            .finally(() => setEnabling(null));
                        }}
                      >
                        {small ? <Power size={14} aria-hidden="true" /> : t('Enable the team')}
                      </Button>
                    );
                  })
                : null}
              {/* All sessions: the session tags under the agents at work (where the engine kept room for them). */}
              {tagRows.map((r) => {
                const list = tagsByAgent.get(r.id);
                if (!list) return null;
                const who = nameOf(r.id);
                return (
                  <div key={r.id} role="group" aria-label={t('Sessions {name} works in', { name: who })} className="absolute flex -translate-x-1/2 gap-1" style={{ left: r.x, top: r.y, width: r.w }}>
                    {list.map((tag) =>
                      tag.id ? (
                        <button
                          key={tag.id}
                          type="button"
                          title={tag.full}
                          aria-label={t('Open the session {session}', { session: tag.full })}
                          onClick={() => setFollow(tag.id)}
                          className="h-[18px] shrink-0 cursor-pointer whitespace-nowrap rounded-full border border-line-strong bg-surface px-[6px] font-sans text-[11px] font-semibold leading-[16px] text-ink shadow-sm hover:border-lapis hover:text-lapis focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-lapis"
                        >
                          <bdi>{tag.text}</bdi>
                        </button>
                      ) : (
                        <span key="more" title={tag.full} aria-label={t('{n} more: {sessions}', { n: tag.text.slice(1), sessions: tag.full })} className="h-[18px] shrink-0 whitespace-nowrap rounded-full border border-line bg-band px-[6px] font-sans text-[11px] font-semibold leading-[16px] text-muted">
                          {tag.text}
                        </span>
                      ),
                    )}
                  </div>
                );
              })}
              {staffError ? (
                <p role="alert" className="absolute inset-x-3 bottom-3 m-0 rounded-lg border border-ochre bg-surface px-3 py-2 text-[13px] text-ochre">{staffError}</p>
              ) : null}
              {!plan ? (
                <div className="absolute inset-0 grid place-items-center p-6 text-center text-muted">
                  {projects.loading || office.loading ? (
                    <p className="m-0">{t('Loading the office…')}</p>
                  ) : projects.error || office.error ? (
                    <p className="m-0 text-ochre">{projects.error ?? office.error}</p>
                  ) : (
                    <div className="flex flex-col items-center gap-3">
                      <p className="m-0">{t('No project yet, so the floor is empty. Add a project, or press Demo to see a simulated day.')}</p>
                      <ButtonLink to={paths.addProject()} variant="primary" size="sm">{t('Add a project')}</ButtonLink>
                    </div>
                  )}
                </div>
              ) : null}
              {plan && view === '3d' && state && !state.ready3 && !state.failed3 ? (
                <p className="pointer-events-none absolute inset-0 m-0 grid place-items-center p-6 text-center text-muted">{t('Loading the 3D office floor…')}</p>
              ) : null}
              {loadError || state?.note ? (
                <div className="pointer-events-none absolute inset-x-2.5 top-2.5 flex flex-col gap-2">
                  {loadError ? <p role="alert" className="m-0 rounded-btn border border-ochre bg-ochre-bg px-3 py-2 text-[13px] text-ochre">{loadError}</p> : null}
                  {state?.note ? <p role="status" className="m-0 max-w-[520px] rounded-btn border border-gold bg-gold-bg px-3 py-2 text-[13px] text-ink">{state.note}</p> : null}
                </div>
              ) : null}
              {plan ? (
                <Button size="sm" className="absolute bottom-2.5 end-2.5" onClick={() => engineRef.current?.resetView(true)} aria-label={t('Fit the whole floor in view')}>
                  {t('Fit')}
                </Button>
              ) : null}
              {selection && plan && engineRef.current ? (
                <AgentCard
                  key={selection.id}
                  sel={selection}
                  plan={plan}
                  engine={engineRef.current}
                  width={hostRef.current?.clientWidth ?? 0}
                  reduced={reduced}
                  demo={demo}
                  session={
                    (followed && (sessionWorkers(followed).includes(selection.id) || followed.role === selection.id) ? followed : null) ??
                    openCards.find((c) => sessionWorkers(c).includes(selection.id)) ??
                    openCards.filter((c) => c.members.includes(selection.id)).sort((a, b) => (a.status === 'working' ? 0 : 1) - (b.status === 'working' ? 0 : 1))[0] ??
                    null
                  }
                  sessions={openCards.filter((c) => sessionWorkers(c).includes(selection.id)).map((c) => sessionLabel(c))}
                  helpers={(() => {
                    const mine = openCards.filter((c) => c.role === selection.id && sessionWorkers(c).includes(selection.id));
                    if (!mine.length) return null;
                    return [...new Set(mine.flatMap((c) => c.running ?? []))].filter((r) => r !== selection.id).map((r) => nameOf(r));
                  })()}
                  last={feed.find((f) => f.from === plan.agents.find((a) => a.id === selection.id)?.name) ?? null}
                  taskTo={(feature) => paths.feature(selOrg, selProject, feature)}
                  onFollow={(id) => setFollow(id)}
                  onClose={() => engineRef.current?.select(null)}
                />
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 border-t border-line px-4 py-2 text-xs text-muted">
              <div className="flex flex-wrap gap-x-3 gap-y-1" aria-label={t('Agent status counts')}>
                {LEGEND.filter((s) => (counts?.[s] ?? 0) > 0 || s === 'working' || s === 'idle' || s === 'waiting').map((s) => (
                  <span key={s} className="inline-flex items-center gap-1.5">
                    <i aria-hidden="true" className={cn('inline-block size-2 rounded-full', STATUS_DOT[s])} />
                    {t(STATUS_LABEL[s])} {formatNumber(counts?.[s] ?? 0)}
                    {s === 'working' && workingSessions ? (
                      <span className="text-muted" title={t('Agents are counted once, however many sessions they work in.')}>
                        {tp(workingSessions, '(in {n} session)', '(in {n} sessions)', { n: formatNumber(workingSessions) })}
                      </span>
                    ) : null}
                  </span>
                ))}
              </div>
              <span className="ms-auto">
                {demo ? t('Demo: simulated events on a sample floor') : data ? (data.synced ? t('{project} · synced from laptops', { project: data.project.name }) : data.cloned ? data.project.name : t('{project} · not on this machine yet', { project: data.project.name })) : ''}
              </span>
              <span className="basis-full">
                {view === '3d'
                  ? t('3D: drag to orbit all the way round, right-drag or Shift-drag to pan, scroll or pinch to zoom, arrow keys rotate.')
                  : t('2D: drag to pan, scroll or pinch to zoom.')}
                {fs.on ? ` ${t('Esc leaves full screen.')}` : ''}
              </span>
            </div>
          </section>

          <aside aria-label={t('Activity')} className="flex min-h-0 min-w-0 flex-col gap-4">
            <section aria-labelledby="needs-head" className="flex flex-col gap-2.5 rounded-card border border-line bg-surface p-4 shadow-card">
              <div className="flex items-center gap-2">
                <h2 id="needs-head" className="m-0 font-display text-lg">{t('Needs you')}</h2>
                <CountBubble count={needCount} className="ms-0" />
                {!demo ? <Link to={paths.approvals()} className="ms-auto text-[13px]">{t('Open the inbox')}</Link> : null}
              </div>
              {followed && otherNeeds > 0 ? <p className="m-0 text-xs text-muted">{t('{n} more in other sessions, in the inbox.', { n: formatNumber(otherNeeds) })}</p> : null}
              <ScrollBox size="short" label={t('Needs you, scrolls')} className="-me-2 pe-2">
              <div aria-live="polite" className="flex flex-col gap-2.5">
                {needCount === 0 ? <p className="m-0 text-muted">{t('Nothing needs you right now.')}</p> : null}
                {demo
                  ? engineNeeds.map((n) => (
                      <article key={n.id} id={`need-${n.id}`} tabIndex={-1} className={cn('rounded-btn border border-gold bg-gold-bg px-3 py-2.5 outline-none', flashNeed === n.id && 'ring-2 ring-[#D9661F] dark:ring-[#F08A3C]')}>
                        <h3 className="m-0 mb-1 font-sans text-[13px] font-semibold text-gold-ink">
                          {n.name} <span className="font-normal text-muted">· {t(n.role)}</span>
                        </h3>
                        <p className="m-0 mb-2">{t(n.text)}</p>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" variant="primary" aria-label={t('Approve: {text}', { text: t(n.text) })} onClick={() => engineRef.current?.finish(n.id)}>{t('Approve')}</Button>
                          <Button
                            size="sm"
                            aria-expanded={replyOpen === n.id}
                            onClick={() => {
                              setReplyOpen(replyOpen === n.id ? null : n.id);
                              setReply('');
                            }}
                          >
                            {t('Reply')}
                          </Button>
                        </div>
                        {replyOpen === n.id ? (
                          <form
                            className="mt-2 flex gap-2"
                            onSubmit={(ev) => {
                              ev.preventDefault();
                              if (!reply.trim()) return;
                              engineRef.current?.finish(n.id, reply.trim());
                              setReplyOpen(null);
                            }}
                          >
                            <label htmlFor={`reply-${n.id}`} className="sr-only">{t('Reply to {name}', { name: n.name })}</label>
                            <Input id={`reply-${n.id}`} className="h-9" placeholder={t('Write a reply')} autoComplete="off" value={reply} onChange={(e) => setReply(e.target.value)} autoFocus />
                            <Button size="sm" variant="primary" type="submit">{t('Send')}</Button>
                          </form>
                        ) : null}
                      </article>
                    ))
                  : shownApprovals.map((a) => (
                      <article key={a.id} id={`need-${a.id}`} tabIndex={-1} className={cn('rounded-btn border border-gold bg-gold-bg px-3 py-2.5 outline-none', flashNeed === a.id && 'ring-2 ring-[#D9661F] dark:ring-[#F08A3C]')}>
                        <h3 className="m-0 mb-1 font-sans text-[13px] font-semibold text-gold-ink">
                          {nameOf(a.requested_by)} <span className="font-normal text-muted">· {approvalKindLabel(a)}{a.feature ? ` · ${a.feature}` : ''}</span>
                        </h3>
                        <p className="m-0 mb-2">{a.title}</p>
                        {a.canDecide ? (
                          <ApprovalActions approval={{ id: a.id, title: a.title, status: 'pending' }} canDecide onDone={decided} />
                        ) : (
                          <p className="m-0 text-[13px] text-muted">{t('Your role on this project cannot decide approvals.')}</p>
                        )}
                      </article>
                    ))}
              </div>
              </ScrollBox>
            </section>
            <section aria-labelledby="feed-head" className="flex min-h-0 flex-1 flex-col gap-2 rounded-card border border-line bg-surface p-4 shadow-card">
              <h2 id="feed-head" className="m-0 font-display text-lg">
                {t('Live feed')}
                {followed ? <span className="ms-2 font-sans text-xs font-semibold text-muted">{sessionLabel(followed)}</span> : null}
              </h2>
              {!shownFeed.length ? (
                <p className="m-0 text-muted">{demo ? t('The demo starts in a moment.') : t('No activity yet. Events show here as your agents work.')}</p>
              ) : null}
              <ScrollBox size="feed" label={t('Live feed, scrolls')} className="-me-2 pe-2">
              <ol role="log" aria-live="off" className="m-0 flex list-none flex-col p-0">
                {feedStep.shown.map((f) => (
                  <li key={f.id} className="border-b border-line py-2 text-[13px] last:border-b-0">
                    <div className="flex justify-between gap-2 text-xs text-muted">
                      <span
                        className={cn(
                          'font-semibold text-ink',
                          f.kind === 'ask' && 'text-gold-ink',
                          f.kind === 'blocked' && 'text-ochre',
                          f.kind === 'you' && 'text-lapis',
                          f.kind === 'done' && 'text-malachite',
                        )}
                      >
                        {f.to ? t('{from} → {to}', { from: f.from, to: f.to }) : f.from}
                        {!followed && f.session && labelOf.has(f.session) ? <span className="ms-1.5 font-normal text-muted">· <bdi>{labelOf.get(f.session)}</bdi></span> : null}
                      </span>
                      <time dateTime={f.at}>{new Date(f.at).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
                    </div>
                    <div>{f.text}</div>
                  </li>
                ))}
                <ShowMore as="li" rest={feedStep.rest} more={feedStep.more} />
              </ol>
              </ScrollBox>
            </section>
          </aside>
        </div>
      </div>
      {!demo && selected ? (
        <SessionsBoard
          open={boardOpen}
          onClose={() => setBoardOpen(false)}
          data={board.data}
          error={board.error}
          org={selOrg}
          project={selProject}
          onChanged={() => void board.reload()}
          onFollow={(id) => {
            setFollow(id);
            setBoardOpen(false);
          }}
          nameOf={nameOf}
        />
      ) : null}
    </>
  );
}

/**
 * An agent's card: it grows from the figure (a click on the floor), with the agent's name, role, department,
 * current task and last activity, and buttons to follow its session and open its task. Esc or a click
 * elsewhere on the floor closes it.
 */
function AgentCard(props: {
  sel: OfficeSelection;
  plan: OfficePlan;
  engine: OfficeEngine;
  width: number;
  reduced: boolean;
  demo: boolean;
  session: SessionCard | null;
  /** The sessions this agent works in now (their names). */
  sessions: string[];
  /** For an agent running sessions as their main role: the sub-agents running in them now (names); else null. */
  helpers: string[] | null;
  last: OfficeFeedItem | null;
  taskTo: (feature: string) => string;
  onFollow: (session: string) => void;
  onClose: () => void;
}) {
  const { sel, plan, engine, width, reduced, demo, session, last, onClose } = props;
  const inner = useRef<HTMLDivElement>(null);
  const agent = plan.agents.find((a) => a.id === sel.id);
  const room = agent ? plan.rooms.find((r) => r.id === agent.dept) : undefined;
  const info = engine.agentInfo(sel.id);
  const below = sel.y < 250;
  useLayoutEffect(() => {
    if (reduced || !inner.current?.animate) return;
    inner.current.animate([{ transform: 'scale(0.15)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
  }, [reduced]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  if (!agent || !info || sel.x < 0) return null;
  const status = info.status;
  const task = info.act ?? (session ? sessionWhat(session) : null);
  const x = width ? Math.min(Math.max(sel.x, 150), width - 150) : sel.x;
  return (
    <div
      role="dialog"
      aria-label={t('{name}, agent card', { name: agent.name })}
      className="absolute z-10 w-[280px]"
      style={{ left: x, top: sel.y, transform: below ? 'translate(-50%, 18px)' : 'translate(-50%, calc(-100% - 18px))' }}
    >
      <div ref={inner} style={{ transformOrigin: `${140 + sel.x - x}px ${below ? '0%' : '100%'}` }} className="rounded-card border border-line bg-surface p-3.5 text-[13px] shadow-card">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="m-0 font-display text-lg leading-tight">{agent.name}</h3>
            <p className="m-0 text-xs text-muted">
              {t(agent.role)} · {room ? t(room.name.replace(/ · Off$/, '')) : ''}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label={t('Close the card')} className="-me-1 -mt-1 grid size-7 place-items-center rounded-btn text-muted hover:bg-band hover:text-ink">
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        <p className="m-0 mt-2 inline-flex items-center gap-1.5 text-xs font-semibold" aria-live="polite">
          <i aria-hidden="true" className={cn('inline-block size-2 rounded-full', STATUS_DOT[status])} />
          {t(STATUS_LABEL[status])}
        </p>
        <dl className="m-0 mt-2 grid gap-1.5">
          <div>
            <dt className="text-xs text-muted">{t('Current task')}</dt>
            <dd className="m-0">{task ? t(task) : t('Nothing right now')}</dd>
          </div>
          {props.sessions.length ? (
            <div>
              <dt className="text-xs text-muted">{t('Working in')}</dt>
              <dd className="m-0">{props.sessions.map((n, i) => <span key={i}>{i ? t(', ') : ''}<bdi>{n}</bdi></span>)}</dd>
            </div>
          ) : null}
          {props.helpers ? (
            <div>
              <dt className="text-xs text-muted">{t('Sub-agents at work')}</dt>
              <dd className="m-0">{props.helpers.length ? props.helpers.join(t(', ')) : t('None right now')}</dd>
            </div>
          ) : null}
          <div>
            <dt className="text-xs text-muted">{t('Last activity')}</dt>
            <dd className="m-0">
              {last ? (
                <>
                  {last.text}{' '}
                  <time dateTime={last.at} className="text-xs text-muted">
                    {new Date(last.at).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' })}
                  </time>
                </>
              ) : (
                t('No activity yet')
              )}
            </dd>
          </div>
        </dl>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" disabled={demo || !session} title={demo ? t('Not in the demo') : !session ? t('No open session for this agent') : undefined} onClick={() => session && props.onFollow(session.id)}>
            {t('Follow this session')}
          </Button>
          {session?.feature && !demo ? (
            <ButtonLink size="sm" to={props.taskTo(session.feature)}>{t('Open the task')}</ButtonLink>
          ) : (
            <Button size="sm" disabled title={demo ? t('Not in the demo') : t('No task for this agent')}>{t('Open the task')}</Button>
          )}
        </div>
      </div>
    </div>
  );
}
