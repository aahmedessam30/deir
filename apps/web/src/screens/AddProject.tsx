// Add a project (mockups: AddProject.dc.html for existing code, AddProjectNew.dc.html for a new or empty
// repo). Four steps: the organization (or none), the source (a folder on this machine in any OS form, or a
// git URL), the stack (detected and editable, or picked from the whole catalog, or left to Imhotep, who
// proposes one for the human to approve), and staffing and budget. POST /api/projects registers it; the
// screen then shows the "deir init" line that sets the repo up.
import { AlertTriangle, Check, CheckCircle2, Copy, FolderGit2, GitBranch, Info, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button, ButtonLink } from '../components/ui/button';
import { Field, FormMessage, Input } from '../components/ui/input';
import { useApi } from '../hooks/useApi';
import { errorMessage } from '../lib/api';
import { cn } from '../lib/cn';
import { formatNumber, t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import { LAYERS, setup, type Catalog, type CatalogStack, type DetectedStack, type PathCheck, type SetupOptions, type Stack, type StaffSuggestion } from '../components/setup/api';
import { StepCard } from '../components/setup/common';
import { orgInitials } from '../lib/format';
import { OrgPicker, recentOrgs, rememberOrg } from '../components/setup/OrgPicker';
import { StackPicker, type ChosenStack } from '../components/setup/StackPicker';
import { rich } from '../lib/rich';
import { roleLabel } from '../lib/labels';
import { WORKSPACE_CHANGED_EVENT } from '../components/AppShell';
import { useDebounced } from '../hooks/useDebounced';
import { slugify } from '../lib/labels';
import { Segmented } from '../components/ui/segmented';

type Mode = 'existing' | 'new';
type Source = 'local' | 'git';

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

/** The last segment of a path in any OS form, or of a git URL, without ".git". */
function lastSegment(text: string): string {
  const t = text.trim().replace(/[\\/]+$/, '');
  const seg = t.split(/[\\/:]/).pop() ?? '';
  return seg.replace(/\.git$/i, '');
}

const STYLE_LABEL: Record<PathCheck['style'], string> = {
  windows: 'Windows path',
  unc: 'Windows network path',
  wsl: 'WSL path to a Windows drive',
  'wsl-unc': 'WSL path seen from Windows',
  posix: 'macOS or Linux path',
  relative: 'Relative path',
};

const HOST_LABEL: Record<SetupOptions['host'], string> = { windows: 'Windows', wsl: 'WSL', posix: 'macOS or Linux' };

function groupStack(chosen: ChosenStack[]): Partial<Stack> {
  const out: Partial<Stack> = {};
  for (const c of chosen) (out[c.layer] ??= []).push(c.id);
  return out;
}

function stackFlag(stack: Partial<Stack>): string {
  return LAYERS.filter((l) => stack[l]?.length)
    .map((l) => `${l}=${stack[l]?.join(',')}`)
    .join(';');
}

function ModeCards({ mode, onMode }: { mode: Mode; onMode: (m: Mode) => void }) {
  const card = (m: Mode, title: string, note: string) => (
    <button
      type="button"
      aria-pressed={mode === m}
      onClick={() => onMode(m)}
      className={cn(
        'box-border flex min-h-16 min-w-0 cursor-pointer flex-col justify-center gap-0.5 rounded-xl px-4 py-3 text-start [flex:1_1_280px]',
        mode === m ? 'border-[1.5px] border-lapis bg-lapis-bg' : 'border border-line-strong bg-surface hover:bg-subtle',
      )}
    >
      <span className={cn('text-[15px] font-semibold', mode === m ? 'text-lapis-ink' : 'text-ink')}>{t(title)}</span>
      <span className="text-[13px] text-muted">{t(note)}</span>
    </button>
  );
  return (
    <nav aria-label={t('What are you adding')} className="flex flex-wrap gap-3">
      {card('existing', 'Existing code', 'A repo that already has code: Deir reads its stack')}
      {card('new', 'New or empty repo', 'Nothing to read yet: you pick the stack, or Imhotep proposes one')}
    </nav>
  );
}

function PathStatus({ check, checking, mode }: { check: PathCheck | null; checking: boolean; mode: Mode }) {
  if (checking && !check) {
    return (
      <span className="inline-flex items-center gap-2 text-xs text-muted">
        <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> {t('Checking the path…')}
      </span>
    );
  }
  if (!check || !check.given) return null;
  if (check.problems.length) return <FormMessage kind="error">{check.problems.join(' ')}</FormMessage>;
  const rows: [string, string][] = [['Form', t(STYLE_LABEL[check.style])]];
  if (check.register_as !== check.given) rows.push(['Saved as', check.register_as]);
  rows.push(['Opens here', check.local || check.normalized]);
  return (
    <div className="flex flex-col gap-2" aria-live="polite">
      <div className="grid gap-x-2.5 gap-y-1 rounded-btn border border-line bg-subtle px-3 py-2.5 [grid-template-columns:88px_minmax(0,1fr)]">
        {rows.map(([k, v]) => (
          <span key={k} className="contents">
            <span className="text-xs text-muted">{t(k)}</span>
            <span dir={k !== 'Form' ? 'ltr' : undefined} className={cn('text-start text-[11.5px] text-ink-2 [overflow-wrap:anywhere]', k !== 'Form' && 'font-mono')}>
              {v}
            </span>
          </span>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {check.exists && check.is_directory ? (
          <Badge tone="done" dot>
            {t('Folder found')}
          </Badge>
        ) : (
          <Badge tone="danger" dot>
            {t('Not found on this machine')}
          </Badge>
        )}
        {check.is_git_repo ? <Badge tone="neutral">{t('git repo')}</Badge> : check.exists ? <Badge tone="neutral">{t('not a git repo yet')}</Badge> : null}
        {check.is_empty ? <Badge tone="neutral">{t('empty')}</Badge> : check.exists && check.is_directory ? <Badge tone="neutral">{tp(check.entries, '{n} item', '{n} items')}</Badge> : null}
        {check.has_deir ? <Badge tone="action">{t('set up by Deir already')}</Badge> : null}
      </div>
      {check.notes.map((n) => (
        <span key={n} className="flex items-start gap-1.5 text-xs text-muted">
          <Info aria-hidden="true" className="mt-px size-3.5 flex-none" />
          {n}
        </span>
      ))}
      {!check.exists ? (
        <span className="text-xs text-muted">
          {mode === 'new' ? t('Create the folder (or clone the empty repo) there before "deir init".') : t('You can still add it: it is registered as not cloned yet, and set up when the code is there.')}
        </span>
      ) : null}
      {check.registered?.length ? (
        <FormMessage kind="error">
          {t('This folder is registered already as {projects}.', {
            projects: check.registered.map((r) => (r.id ? `${r.org ?? t('standalone')}/${r.id}` : r.name)).join(t(', ')),
          })}
        </FormMessage>
      ) : null}
    </div>
  );
}

function StaffList({ staff, loading }: { staff: StaffSuggestion[] | undefined; loading: boolean }) {
  if (!staff) return <p className="m-0 text-[13px] text-muted">{loading ? t('Reading the roster…') : t('Pick an organization to see its roster.')}</p>;
  const on = staff.filter((s) => s.suggested);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <span className="text-[13px] font-semibold text-ink-2">{t('Suggested staff')}</span>
        <span className="text-xs text-muted">{t('{on} of {total} enabled', { on: formatNumber(on.length), total: formatNumber(staff.length) })}</span>
      </div>
      <ul className="m-0 grid list-none gap-2 p-0 [grid-template-columns:repeat(auto-fill,minmax(min(240px,100%),1fr))]">
        {on.map((s) => (
          <li key={s.role} className="flex min-w-0 items-center gap-2.5 rounded-[10px] border border-line bg-surface px-2.5 py-2">
            <span aria-hidden="true" className="box-border flex size-8 flex-none items-center justify-center rounded-full border-[2.5px] border-faience bg-surface font-display text-[13px]">
              {orgInitials(s.name, 1)}
            </span>
            <span className="flex min-w-0 flex-col gap-px">
              <span className="text-[13px]">
                <b className="font-semibold">{s.name}</b> <span className="text-muted">· {roleLabel(s.role)}</span>
                {s.runtime === 'codex' ? <span className="text-muted"> {t('on Codex')}</span> : null}
              </span>
              <span className="truncate text-xs text-muted">{s.reason}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CopyLine({ text }: { text: string }) {
  const [done, setDone] = useState<boolean | 'failed'>(false);
  // The tick (or the failure) shows for a moment; the timer goes with the component.
  useEffect(() => {
    if (done === false) return;
    const id = setTimeout(() => setDone(false), done === true ? 1500 : 4000);
    return () => clearTimeout(id);
  }, [done]);
  return (
    <div className="flex items-center gap-2 rounded-btn border border-line bg-subtle px-3 py-2">
      <code dir="ltr" className="min-w-0 flex-auto text-start text-[12.5px] [overflow-wrap:anywhere]">
        {text}
      </code>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t('Copy the command')}
        onClick={() => {
          if (!navigator.clipboard) return setDone('failed');
          navigator.clipboard.writeText(text).then(
            () => setDone(true),
            () => setDone('failed'),
          );
        }}
      >
        {done === true ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
      </Button>
      <span role="status" className={done === 'failed' ? 'text-xs text-ochre' : 'sr-only'}>
        {done === 'failed' ? t('Copy failed: select the command and copy it yourself.') : done ? t('Copied') : ''}
      </span>
    </div>
  );
}

interface Created {
  org: string | null;
  id: string;
  name: string;
  command: string;
  local: boolean;
  imhotep: boolean;
}

function Success({ created, onAnother }: { created: Created; onAnother: () => void }) {
  return (
    <section className="flex min-w-0 flex-col gap-3.5 rounded-card border border-line bg-surface p-5 shadow-card" aria-live="polite">
      <div className="flex items-center gap-3">
        <CheckCircle2 aria-hidden="true" className="size-7 flex-none text-malachite" />
        <div className="flex flex-col gap-px">
          <h2 className="m-0 font-display text-xl leading-[26px]">{t('{name} is added', { name: created.name })}</h2>
          <span className="text-[13px] text-muted">
            {created.org ? t('In {org}.', { org: created.org }) : t('A standalone project.')} {t('Its agents start once the repo is set up.')}
          </span>
        </div>
      </div>
      <p className="m-0 text-sm text-ink-2">
        {created.local ? t('Next, set up the repo: run this in a terminal, in the project folder.') : t('Next, clone the repo, then run this in a terminal, in the clone.')}
        {created.imhotep ? ` ${t('Then tell Horus what to build: Imhotep proposes a stack and asks you to approve it.')}` : ''}
      </p>
      <CopyLine text={created.command} />
      <div className="flex flex-wrap gap-2">
        <ButtonLink variant="primary" to={paths.project(created.org, created.id)}>
          {t('Open project')}
        </ButtonLink>
        <Button onClick={onAnother}>{t('Add another project')}</Button>
      </div>
    </section>
  );
}

const BLANK_CHECK: Omit<PathCheck, 'given' | 'register_as' | 'problems'> = {
  style: 'relative',
  normalized: '',
  local: '',
  host: 'posix',
  absolute: false,
  exists: false,
  is_directory: false,
  is_git_repo: false,
  is_empty: false,
  has_deir: false,
  entries: 0,
  notes: [],
};

export default function AddProject() {
  const [params, setParams] = useSearchParams();
  const mode: Mode = params.get('mode') === 'new' ? 'new' : 'existing';
  const setMode = (m: Mode) => {
    const next = new URLSearchParams(params);
    if (m === 'new') next.set('mode', 'new');
    else next.delete('mode');
    setParams(next, { replace: true });
  };

  const opts = useApi(setup.options, []);
  const cat = useApi<Catalog>(setup.catalog, []);

  // 1. Organization: ?org= first, else the one used last, else the only one.
  const [org, setOrg] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const o = opts.data;
    if (!o || org !== undefined) return;
    const q = params.get('org');
    if (q === 'none' && o.can_standalone) return setOrg(null);
    if (q && o.orgs.some((x) => x.id === q)) return setOrg(q);
    const recent = recentOrgs().find((r) => o.orgs.some((x) => x.id === r));
    if (recent) return setOrg(recent);
    if (o.orgs.length === 1) return setOrg(o.orgs[0]?.id ?? null);
    if (!o.orgs.length && o.can_standalone) setOrg(null);
  }, [opts.data, org, params]);
  const orgName = org ? (opts.data?.orgs.find((o) => o.id === org)?.name ?? org) : null;

  // 2. Source.
  const [source, setSource] = useState<Source>('local');
  const [path, setPath] = useState('');
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [description, setDescription] = useState('');

  const dPath = useDebounced(path.trim(), 350);
  const [check, setCheck] = useState<PathCheck | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (source !== 'local' || !dPath) {
      setCheck(null);
      return;
    }
    const ac = new AbortController();
    setChecking(true);
    setup.validatePath(dPath, org, ac.signal).then(
      (c) => {
        setCheck(c);
        setChecking(false);
      },
      (e: unknown) => {
        if (ac.signal.aborted) return;
        setCheck({ ...BLANK_CHECK, given: dPath, register_as: dPath, problems: [errorMessage(e)] });
        setChecking(false);
      },
    );
    return () => ac.abort();
  }, [dPath, source, org]);

  // Name and id follow the folder or URL until the person edits them.
  useEffect(() => {
    const seg = lastSegment(source === 'local' ? path : url);
    if (!nameTouched) setName(seg);
    if (!idTouched && !nameTouched) setId(slugify(seg, 60));
  }, [path, url, source, nameTouched, idTouched]);
  useEffect(() => {
    if (!idTouched && nameTouched) setId(slugify(name, 60));
  }, [name, nameTouched, idTouched]);

  const dId = useDebounced(id, 300);
  const [idTaken, setIdTaken] = useState<string[] | null>(null);
  useEffect(() => {
    if (!ID_RE.test(dId)) {
      setIdTaken(null);
      return;
    }
    const ac = new AbortController();
    setup.idTaken(dId, ac.signal).then(
      (r) => setIdTaken(r.taken ? r.scopes : null),
      () => setIdTaken(null),
    );
    return () => ac.abort();
  }, [dId]);

  // 3. Stack.
  const [detected, setDetected] = useState<DetectedStack[] | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [added, setAdded] = useState<ChosenStack[]>([]);
  const [picked, setPicked] = useState<ChosenStack[]>([]);
  const [stackChoice, setStackChoice] = useState<'pick' | 'imhotep'>('pick');
  const folderReady = source === 'local' && !!check && check.exists && check.is_directory && !check.problems.length;
  const folderLocal = folderReady && check ? check.local : '';
  useEffect(() => {
    if (mode !== 'existing' || !folderLocal) {
      setDetected(null);
      setDetectError(null);
      return;
    }
    const ac = new AbortController();
    setDetecting(true);
    setup.detect(folderLocal, org, ac.signal).then(
      (r) => {
        setDetected(r.detected);
        setDetectError(null);
        setRemoved(new Set());
        setDetecting(false);
      },
      (e: unknown) => {
        if (ac.signal.aborted) return;
        setDetected(null);
        setDetectError(errorMessage(e));
        setDetecting(false);
      },
    );
    return () => ac.abort();
  }, [mode, folderLocal, org]);

  const chosen: ChosenStack[] = useMemo(() => {
    if (mode === 'new') return picked;
    const fromRepo: ChosenStack[] = (detected ?? [])
      .filter((d) => !removed.has(d.id))
      .map((d) => ({ id: d.id, layer: d.layer, label: d.label, origin: 'detected' as const, evidence: d.evidence }));
    return [...fromRepo, ...added.filter((a) => !fromRepo.some((f) => f.id === a.id))];
  }, [mode, picked, detected, removed, added]);

  const toggle = (st: CatalogStack) => {
    const has = chosen.some((c) => c.id === st.id);
    if (mode === 'new') {
      setPicked((p) => (has ? p.filter((c) => c.id !== st.id) : [...p, { id: st.id, layer: st.layer, label: st.label, origin: 'picked' }]));
      return;
    }
    const isDetected = detected?.some((d) => d.id === st.id);
    if (has) {
      if (isDetected) setRemoved((r) => new Set(r).add(st.id));
      setAdded((a) => a.filter((c) => c.id !== st.id));
    } else if (isDetected) {
      setRemoved((r) => {
        const n = new Set(r);
        n.delete(st.id);
        return n;
      });
    } else setAdded((a) => [...a, { id: st.id, layer: st.layer, label: st.label, origin: 'added' }]);
  };
  const clearAll = () => {
    if (mode === 'new') setPicked([]);
    else {
      setRemoved(new Set((detected ?? []).map((d) => d.id)));
      setAdded([]);
    }
  };

  const useImhotep = mode === 'new' && stackChoice === 'imhotep';
  const finalStack = useMemo(() => (useImhotep ? {} : groupStack(chosen)), [useImhotep, chosen]);

  // 4. Staffing and budget.
  const dStackKey = useDebounced(JSON.stringify(finalStack), 300);
  const staff = useApi(org === undefined ? null : () => setup.staff(org, JSON.parse(dStackKey) as Partial<Stack>, mode === 'new'), [org, dStackKey, mode]);
  const [budgetMode, setBudgetMode] = useState<'unlimited' | 'limited'>('unlimited');
  const [monthly, setMonthly] = useState('');
  const [daily, setDaily] = useState('');

  // Submit.
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const top = useRef<HTMLDivElement>(null);

  const problems: string[] = [];
  if (org === undefined) problems.push(t('Choose an organization, or No organization.'));
  if (source === 'local' && !path.trim()) problems.push(t('Enter the folder path.'));
  if (source === 'local' && check?.problems.length) problems.push(t('Fix the folder path.'));
  if (source === 'local' && check?.registered?.length) problems.push(t('This folder is registered already.'));
  if (source === 'git' && !/^(https?:\/\/|git@|ssh:\/\/)\S+$/.test(url.trim())) problems.push(t('Enter the repository URL (https://… or git@…).'));
  if (!name.trim()) problems.push(t('Enter the project name.'));
  if (!ID_RE.test(id)) problems.push(t('The id takes lowercase letters, digits and dashes.'));
  if (idTaken) problems.push(t('The id {id} is used already.', { id }));
  if (mode === 'new' && stackChoice === 'pick' && !picked.length) problems.push(t('Pick at least one stack, or let Imhotep propose one.'));
  const monthlyN = Number(monthly);
  const dailyN = daily.trim() ? Number(daily) : undefined;
  if (budgetMode === 'limited' && !(monthlyN > 0)) problems.push(t('Enter a monthly limit above 0.'));
  if (budgetMode === 'limited' && dailyN !== undefined && !(dailyN > 0)) problems.push(t('The daily cap must be above 0, or empty.'));

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (problems.length || org === undefined) {
      setError(problems.join(' '));
      return;
    }
    setBusy(true);
    setError(null);
    const repo = source === 'local' ? { path: check?.register_as || path.trim() } : { url: url.trim() };
    const stack = useImhotep ? undefined : finalStack;
    try {
      await setup.create({
        id,
        name: name.trim(),
        org,
        status: mode === 'new' ? 'new' : 'active',
        repo,
        ...(stack && Object.keys(stack).length ? { stack } : {}),
        ...(description.trim() ? { notes: description.trim() } : {}),
        ...(budgetMode === 'limited' ? { budget: { mode: 'limited' as const, monthly_usd: monthlyN, ...(dailyN ? { daily_usd: dailyN } : {}) } } : {}),
      });
      if (org) rememberOrg(org);
      window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
      const flag = stack ? stackFlag(stack) : '';
      const command = [
        'deir init',
        ...(org ? [`--company ${org}`] : []),
        `--project ${id}`,
        ...(name.trim() !== id ? [`--name "${name.trim().replace(/"/g, '\\"')}"`] : []),
        ...(mode === 'new' ? ['--new'] : []),
        // init reads a declared stack from the flag: the picked stack, or the detected one as edited here.
        ...(flag && (mode === 'new' || added.length || removed.size) ? [`--stack "${flag}"`] : []),
      ].join(' ');
      setCreated({ org, id, name: name.trim(), command, local: source === 'local', imhotep: useImhotep });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setCreated(null);
    setPath('');
    setUrl('');
    setName('');
    setId('');
    setNameTouched(false);
    setIdTouched(false);
    setDescription('');
    setPicked([]);
    setAdded([]);
    setRemoved(new Set());
    opts.reload();
  };

  const crumbs = [{ label: t('Organizations'), to: paths.home() }, ...(org ? [{ label: orgName ?? org, to: paths.org(org) }] : []), { label: t('Add project') }];
  const header = (
    <PageHeader
      crumbs={crumbs}
      title={t('Add project')}
      description={t('Point Deir at a repo, with code or still empty. Put it under an organization or keep it standalone. Deir sets up the stack and suggests who should work on it.')}
    />
  );

  if (opts.error) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <FormMessage kind="error">{opts.error}</FormMessage>
      </div>
    );
  }

  if (created) {
    return (
      <div ref={top} className="flex flex-col gap-6">
        {header}
        <Success created={created} onAnother={reset} />
      </div>
    );
  }

  const host = opts.data?.host ?? 'posix';
  const detectedCount = mode === 'existing' ? chosen.filter((c) => c.origin === 'detected').length : 0;
  const addedCount = mode === 'existing' ? chosen.filter((c) => c.origin === 'added').length : 0;
  const emptyRepoHint = mode === 'existing' && !!check?.is_empty;
  const codeInNewHint = mode === 'new' && !!check && check.exists && check.entries > 0;

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-6">
      {header}
      <ModeCards mode={mode} onMode={setMode} />

      <StepCard n={1} title={t('Organization')} note={t('Where this project belongs. A project can also stand on its own.')}>
        <div className="flex flex-wrap items-start gap-x-7 gap-y-5">
          <div className="min-w-0 max-w-[580px] [flex:1_1_460px]">
            {opts.loading && !opts.data ? (
              <p className="m-0 text-[13px] text-muted">{t('Loading organizations…')}</p>
            ) : opts.data && !opts.data.orgs.length && !opts.data.can_standalone ? (
              <FormMessage kind="info">{t('You are not an owner of any organization, so you cannot add projects here.')}</FormMessage>
            ) : opts.data ? (
              <OrgPicker orgs={opts.data.orgs} value={org} onChange={setOrg} canStandalone={opts.data.can_standalone} standaloneCount={opts.data.standalone_projects} />
            ) : null}
          </div>
          <div className="flex min-w-0 flex-col gap-2.5 pt-[26px] [flex:1_1_240px]">
            <p className="m-0 text-[13px] leading-[19px] text-ink-2">
              {t('Recent shows the organizations you used last. Type to search the rest by name, id or git owner; the list scrolls inside its box however many there are.')}
            </p>
            <p className="m-0 text-[13px] leading-[19px] text-muted">{t('You can move the project into an organization later. Its features, history and spend move with it.')}</p>
          </div>
        </div>
      </StepCard>

      <StepCard n={2} title={t('Source')} note={t('Where the code lives, or will live')}>
        <div role="radiogroup" aria-label={t('Project source')} className="flex flex-wrap items-start gap-3.5">
          <div className={cn('flex min-w-0 flex-col gap-3 rounded-xl bg-surface p-4 [flex:1_1_380px]', source === 'local' ? 'border-[1.5px] border-lapis' : 'border border-line-strong')}>
            <label className="flex cursor-pointer items-center gap-2.5">
              <input type="radio" name="source" checked={source === 'local'} onChange={() => setSource('local')} className="size-[18px] flex-none accent-[var(--lapis)]" />
              <FolderGit2 aria-hidden="true" className="size-5 flex-none text-ink-2" />
              <span className="flex flex-col gap-px">
                <span className="text-[15px] font-semibold">{t('Local folder')}</span>
                <span className="text-xs text-muted">{t('A folder on the computer that runs Deir ({host})', { host: t(HOST_LABEL[host]) })}</span>
              </span>
            </label>
            {source === 'local' ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <Field label={t('Folder path')} hint={t('Any path on the computer that runs Deir. Windows, WSL, macOS and Linux paths all work. Deir reads the folder in place; nothing is copied.')}>
                  {({ id: fid, describedBy, invalid }) => (
                    <Input
                      id={fid}
                      aria-describedby={describedBy}
                      aria-invalid={invalid || !!check?.problems.length}
                      value={path}
                      onChange={(e) => setPath(e.target.value)}
                      placeholder={host === 'windows' ? 'C:\\Users\\you\\code\\my-app' : host === 'wsl' ? '/home/you/code/my-app' : '/Users/you/code/my-app'}
                      spellCheck={false}
                      autoComplete="off"
                      dir="ltr"
                      className="text-start font-mono text-[13px]"
                    />
                  )}
                </Field>
                <PathStatus check={check} checking={checking} mode={mode} />
                <div className="grid gap-x-2.5 gap-y-1 rounded-btn border border-line bg-subtle px-3 py-2.5 [grid-template-columns:64px_minmax(0,1fr)]">
                  {[
                    ['Windows', 'C:\\Users\\you\\code\\my-app'],
                    ['WSL', '\\\\wsl$\\Ubuntu\\home\\you\\code\\my-app'],
                    ['macOS', '/Users/you/code/my-app'],
                    ['Linux', '/home/you/code/my-app'],
                  ].map(([k, v]) => (
                    <span key={k} className="contents">
                      <span className="text-xs text-muted">{k}</span>
                      <span dir="ltr" className="text-start font-mono text-[11.5px] text-ink-2 [overflow-wrap:anywhere]">
                        {v}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          <div className={cn('flex min-w-0 flex-col gap-3 rounded-xl bg-surface p-4 [flex:1_1_380px]', source === 'git' ? 'border-[1.5px] border-lapis' : 'border border-line-strong')}>
            <label className="flex cursor-pointer items-center gap-2.5">
              <input type="radio" name="source" checked={source === 'git'} onChange={() => setSource('git')} className="size-[18px] flex-none accent-[var(--lapis)]" />
              <GitBranch aria-hidden="true" className="size-5 flex-none text-ink-2" />
              <span className="flex flex-col gap-px">
                <span className="text-[15px] font-semibold">{t('Git URL')}</span>
                <span className="text-xs text-muted">{t('GitHub or any git host')}</span>
              </span>
            </label>
            {source === 'git' ? (
              <Field label={t('Repository URL')} hint={t('Registered as not cloned yet: Deir makes no network calls. Clone it, then run deir init in the clone.')}>
                {({ id: fid, describedBy }) => (
                  <Input
                    id={fid}
                    aria-describedby={describedBy}
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://github.com/your-org/my-app"
                    spellCheck={false}
                    autoComplete="off"
                    dir="ltr"
                    className="text-start font-mono text-[13px]"
                  />
                )}
              </Field>
            ) : null}
          </div>
        </div>
        {emptyRepoHint ? (
          <FormMessage kind="info">
            {t('This folder is empty, so there is no stack to detect.')}{' '}
            <Button variant="link" onClick={() => setMode('new')} className="underline">
              {t('Add it as a new or empty repo')}
            </Button>
          </FormMessage>
        ) : null}
        {codeInNewHint ? (
          <FormMessage kind="info">
            {rich(t('This folder already has code. {action} so Deir reads its stack.'), {
              action: (
                <Button variant="link" onClick={() => setMode('existing')} className="underline">
                  {t('Add it as existing code')}
                </Button>
              ),
            })}
          </FormMessage>
        ) : null}
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr))]">
          <Field label={t('Project name')}>
            {({ id: fid }) => (
              <Input
                id={fid}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameTouched(true);
                }}
                placeholder={t('My app')}
              />
            )}
          </Field>
          <Field
            label={t('Id')}
            hint={idTaken ? undefined : t('Lowercase letters, digits and dashes. Used in paths and commands.')}
            error={idTaken ? t('Used already ({scopes}).', { scopes: idTaken.join(t(', ')) }) : id && !ID_RE.test(id) ? t('Lowercase letters, digits and dashes only.') : null}
          >
            {({ id: fid, describedBy, invalid }) => (
              <Input
                id={fid}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                value={id}
                onChange={(e) => {
                  setId(e.target.value);
                  setIdTouched(true);
                }}
                placeholder="my-app"
                spellCheck={false}
                dir="ltr"
                className="text-start font-mono text-[13px]"
              />
            )}
          </Field>
        </div>
        <Field label={t('Description')}>
          {({ id: fid }) => <Input id={fid} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('What this project is, in a line')} />}
        </Field>
      </StepCard>

      <StepCard
        n={3}
        title={t('Stack')}
        note={
          mode === 'existing'
            ? source === 'git'
              ? t('Deir reads the stack when the repo is cloned and set up. Add what you know now, or leave it.')
              : t("Read from the repo's files and selected for you. Add anything Deir missed.")
            : t('Nothing to detect yet. Choose it, or let Imhotep propose one.')
        }
        aside={
          mode === 'existing' && (detectedCount || addedCount) ? (
            <>
              {detectedCount ? <Badge tone="done">{tp(detectedCount, '{n} detected', '{n} detected')}</Badge> : null}
              {addedCount ? <Badge tone="action">{tp(addedCount, '{n} added', '{n} added')}</Badge> : null}
            </>
          ) : null
        }
      >
        {mode === 'new' ? (
          <div role="radiogroup" aria-label={t('How to choose the stack')} className="flex flex-col gap-3">
            <label className={cn('flex cursor-pointer items-start gap-2.5 rounded-xl bg-surface p-4', stackChoice === 'pick' ? 'border-[1.5px] border-lapis' : 'border border-line-strong')}>
              <input type="radio" name="stack-choice" checked={stackChoice === 'pick'} onChange={() => setStackChoice('pick')} className="mt-0.5 size-[18px] flex-none accent-[var(--lapis)]" />
              <span className="flex flex-col gap-px">
                <span className="text-[15px] font-semibold">{t('Pick the stack now')}</span>
                <span className="text-[13px] text-muted">
                  {(cat.data?.total ?? opts.data?.catalog_total) !== undefined
                    ? tp(cat.data?.total ?? opts.data?.catalog_total ?? 0, 'Choose from the {n} stack in the catalog. Pick as many as the project needs.', 'Choose from the {n} stacks in the catalog. Pick as many as the project needs.')
                    : t('Choose from the stacks in the catalog. Pick as many as the project needs.')}
                </span>
              </span>
            </label>
            {stackChoice === 'pick' ? (
              cat.data ? (
                <StackPicker catalog={cat.data} chosen={chosen} onToggle={toggle} onClear={clearAll} emptyNote={t('Nothing picked yet. Search or browse the catalog.')} />
              ) : (
                <p className="m-0 text-[13px] text-muted">{cat.error ?? t('Loading the catalog…')}</p>
              )
            ) : null}
            <label className={cn('flex cursor-pointer items-start gap-2.5 rounded-xl p-4', stackChoice === 'imhotep' ? 'border-[1.5px] border-gold-ink bg-gold-bg' : 'border border-line-strong bg-surface')}>
              <input type="radio" name="stack-choice" checked={stackChoice === 'imhotep'} onChange={() => setStackChoice('imhotep')} className="mt-0.5 size-[18px] flex-none accent-[var(--lapis)]" />
              <span className="flex flex-col gap-px">
                <span className="text-[15px] font-semibold">{t('Let Imhotep propose a stack after the first brief')}</span>
                <span className="text-[13px] text-muted">
                  {t(
                    'Imhotep, the architect, reads your first brief and proposes a stack with reasons. It waits for your approval (in Approvals, or in chat); nothing is built until you approve, then Imhotep scaffolds the repo.',
                  )}
                </span>
              </span>
            </label>
            <span className="text-xs text-muted">{t('The stack stays editable. After the first scaffold Deir detects it again from the files and shows you any difference.')}</span>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {detecting ? (
              <span className="inline-flex items-center gap-2 text-[13px] text-muted">
                <Loader2 aria-hidden="true" className="size-4 animate-spin" /> {t("Reading the repo's files…")}
              </span>
            ) : null}
            {detectError ? <FormMessage kind="error">{detectError}</FormMessage> : null}
            {detected && !detected.length ? <FormMessage kind="info">{t('Deir found no stack it knows in this folder. Pick it from the catalog.')}</FormMessage> : null}
            {cat.data ? (
              <StackPicker
                catalog={cat.data}
                chosen={chosen}
                onToggle={toggle}
                onClear={clearAll}
                emptyNote={
                  source === 'local'
                    ? folderReady
                      ? t('Nothing selected.')
                      : t('Enter a folder path above: Deir reads its stack.')
                    : t('Nothing selected. Deir detects the stack once the repo is cloned and set up.')
                }
              />
            ) : (
              <p className="m-0 text-[13px] text-muted">{cat.error ?? t('Loading the catalog…')}</p>
            )}
          </div>
        )}
      </StepCard>

      <StepCard n={4} title={t('Staffing and budget')} note={t('A suggestion from the stack. Change anything.')}>
        <StaffList staff={staff.data?.staff} loading={staff.loading} />
        <span className="text-xs text-muted">
          {org ? t('Who works on it follows the organization roster.') : t('Who works on it follows the workspace roster.')}{' '}
          {org ? (
            <Link to={paths.org(org)} className="font-semibold no-underline">
              {t('Change staffing')}
            </Link>
          ) : null}
        </span>
        <div className="flex flex-col gap-3 border-t border-line pt-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[13px] font-semibold text-ink-2">{t('Budget')}</span>
            <Segmented size="md"
              label={t('Budget')}
              value={budgetMode}
              onChange={setBudgetMode}
              options={[
                { value: 'unlimited', label: t('Unlimited') },
                { value: 'limited', label: t('Set a limit') },
              ]}
              className="w-[260px]"
            />
          </div>
          {budgetMode === 'unlimited' ? (
            <p className="m-0 text-[13px] text-muted">
              {t('No limit: agents keep working and Deir only records the spend. Switch to Set a limit any time to add a monthly amount and an optional daily cap.')}
            </p>
          ) : (
            <div className="flex flex-wrap gap-4">
              <Field label={t('Monthly limit')} hint={t('Agents pause here and Horus asks you.')} className="w-[240px]">
                {({ id: fid, describedBy }) => (
                  <div className="flex items-center gap-2">
                    <span className="text-muted">$</span>
                    <Input id={fid} aria-describedby={describedBy} inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} placeholder="200" />
                    <span className="whitespace-nowrap text-xs text-muted">{t('per month')}</span>
                  </div>
                )}
              </Field>
              <Field label={t('Daily cap (optional)')} hint={t('Leave empty for no daily cap.')} className="w-[240px]">
                {({ id: fid, describedBy }) => (
                  <div className="flex items-center gap-2">
                    <span className="text-muted">$</span>
                    <Input id={fid} aria-describedby={describedBy} inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} placeholder="20" />
                    <span className="whitespace-nowrap text-xs text-muted">{t('per day')}</span>
                  </div>
                )}
              </Field>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-1 rounded-btn border border-line bg-subtle px-3 py-2.5">
          <span className="text-[13px] font-semibold text-ink-2">{t('No lane to pick here.')}</span>
          <span className="text-[13px] text-muted">
            {t(
              'Horus picks a lane for each request you send in chat: a bug fix goes to the Fix lane, a new feature to the Full lane, docs to the Docs lane, a design change to the Design lane. You choose which lanes the project allows on its page.',
            )}
          </span>
        </div>
      </StepCard>

      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" size="lg" disabled={busy || org === undefined}>
          {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
          {t('Create project')}
        </Button>
        <ButtonLink to={org ? paths.org(org) : paths.home()} size="lg">
          {t('Cancel')}
        </ButtonLink>
        <span className="text-[13px] text-muted">
          {mode === 'new'
            ? useImhotep
              ? t('Imhotep proposes the stack on the first brief; you approve it.')
              : t('Imhotep scaffolds the repo on the first brief, then Deir detects the stack again.')
            : t('Horus writes CLAUDE.md and AGENTS.md into the repo when it is set up.')}
        </span>
      </div>
      {problems.length && !error ? (
        <p className="m-0 flex items-start gap-1.5 text-xs text-muted">
          <AlertTriangle aria-hidden="true" className="mt-px size-3.5 flex-none" />
          {problems[0]}
        </p>
      ) : null}
    </form>
  );
}
