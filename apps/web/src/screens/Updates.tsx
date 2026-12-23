// Updates: every project on this computer whose agent files this version of Deir would change, or that misses
// skills, by organization. Pick projects, then update their agents (each project's files are copied aside
// first) or install their skills (after the sources to download from are shown and confirmed). One project at a
// time, so each row says how it went. At the computer only; a phone sees the counts on Home.
import { CircleAlert, CircleCheck, Download, LoaderCircle, RefreshCw } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { OrgSwitcher } from '../components/OrgPicker';
import { PageHeader } from '../components/PageHeader';
import { problemSummary } from '../components/skills/InstallSkills';
import { updatesApi } from '../components/updates/api';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardHeader } from '../components/ui/card';
import { Dialog } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { ScrollBox, Stepped } from '../components/ui/scroll';
import { Segmented } from '../components/ui/segmented';
import { workApi, type SkillInstallJob } from '../components/work/api';
import { EmptyState, ErrorState, LoadingState } from '../components/work/ui';
import { useApi } from '../hooks/useApi';
import { errorMessage, org as orgApi } from '../lib/api';
import { formatNumber, t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import { canPick, groupUpdates, isBehind, skillSources, updateKey, type ProjectUpdate, type UpdateGroup } from '../lib/updates';

type Progress = { state: 'wait' | 'now' } | { state: 'done' | 'failed'; text: string };
interface Result {
  updated: number;
  failed: number;
  /** Projects whose agents changed while a session may be open there. */
  reopen: string[];
  backups: string | null;
}

/** The backups' folder, from one project's copy inside it. */
const parentOf = (dir: string) => dir.replace(/[\\/][^\\/]+$/, '');

async function installAll(p: ProjectUpdate): Promise<SkillInstallJob> {
  let { job } = await workApi.installSkills(p.org, p.id, p.skills.map((s) => s.id), 'local');
  while (job.status === 'running') {
    await new Promise((r) => setTimeout(r, 700));
    ({ job } = await workApi.installJob(p.org, p.id, job.id));
  }
  return job;
}

export default function Updates() {
  // Every project is compared when the page opens; after a run, only the ones that changed.
  const first = useRef(true);
  const { data, error, loading, reload } = useApi(() => {
    const fresh = first.current;
    first.current = false;
    return updatesApi.list(fresh);
  }, []);
  const companies = useApi(() => orgApi.list(), []);
  const [org, setOrg] = useState('');
  const [q, setQ] = useState('');
  const [show, setShow] = useState<'behind' | 'all'>('behind');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<Readonly<Record<string, Progress>>>({});
  const [busy, setBusy] = useState<'agents' | 'skills' | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [asking, setAsking] = useState(false);
  // The list as it was before the last run: a project that ran hides what it said until the new list is here.
  const [before, setBefore] = useState<typeof data>();

  const projects = useMemo(() => data?.projects ?? [], [data]);
  // A project that just ran stays in view with how it went, although it is no longer behind.
  const ran = (p: ProjectUpdate) => !!progress[updateKey(p)];
  const groups = groupUpdates(show === 'all' ? projects : projects.filter((p) => isBehind(p) || ran(p)), { org, q });
  const visible = groups.flatMap((g) => g.projects).filter(canPick);
  const chosen = visible.filter((p) => picked.has(updateKey(p)));
  const toUpdate = chosen.filter((p) => p.can_update && p.files.length);
  const toInstall = chosen.filter((p) => p.can_install && p.skills.length);
  const behindIn = useMemo(() => {
    const n = new Map<string, number>();
    for (const p of projects) if (p.org && isBehind(p)) n.set(p.org, (n.get(p.org) ?? 0) + 1);
    return n;
  }, [projects]);

  const pick = (list: ProjectUpdate[], on: boolean) =>
    setPicked((now) => {
      const next = new Set(now);
      for (const p of list) if (on) next.add(updateKey(p));
      else next.delete(updateKey(p));
      return next;
    });

  /** Run one step per project, in order; a project that fails does not stop the others. */
  async function run(kind: 'agents' | 'skills', list: ProjectUpdate[], step: (p: ProjectUpdate) => Promise<{ text: string; ok: boolean; backup?: string | null }>) {
    setBusy(kind);
    setBefore(data);
    setResult(null);
    setProgress(Object.fromEntries(list.map((p) => [updateKey(p), { state: 'wait' }])));
    const set = (p: ProjectUpdate, v: Progress) => setProgress((now) => ({ ...now, [updateKey(p)]: v }));
    const out: Result = { updated: 0, failed: 0, reopen: [], backups: null };
    for (const p of list) {
      set(p, { state: 'now' });
      try {
        const r = await step(p);
        set(p, { state: r.ok ? 'done' : 'failed', text: r.text });
        if (r.ok) out.updated++;
        else out.failed++;
        if (r.ok && p.open_sessions) out.reopen.push(p.id);
        if (r.backup) out.backups = parentOf(r.backup);
      } catch (e) {
        out.failed++;
        set(p, { state: 'failed', text: errorMessage(e) });
      }
    }
    setResult(out);
    setBusy(null);
    setPicked(new Set());
    reload();
  }

  const updateAgents = () =>
    run('agents', toUpdate, async (p) => {
      const r = await updatesApi.apply(p.org, p.id);
      return { ok: true, text: r.changed ? tp(r.changed, '{n} file updated', '{n} files updated') : t('Already up to date'), backup: r.backup };
    });
  const installSkills = () => {
    setAsking(false);
    return run('skills', toInstall, async (p) => {
      const job = await installAll(p);
      const why = [problemSummary(job.problems), job.status === 'failed' && !job.problems.length ? (job.message ?? '') : ''].filter(Boolean).join(' · ');
      const done = job.installed.length ? tp(job.installed.length, 'Installed {n} skill', 'Installed {n} skills') : '';
      return { ok: job.status !== 'failed', text: [done, why].filter(Boolean).join(' · ') || t('Nothing was installed.') };
    });
  };

  const allOn = visible.length > 0 && chosen.length === visible.length;
  const counts = data?.counts;
  return (
    <>
      <PageHeader
        crumbs={[{ label: t('Workspace'), to: paths.home() }, { label: t('Updates') }]}
        title={t('Updates')}
        description={t('Projects whose agents are older than this version of Deir, or that are missing skills.')}
        picker={
          <OrgSwitcher
            list={companies.data ?? []}
            value={org}
            all={t('All organizations')}
            line={(c) => (behindIn.get(c.id) ? tp(behindIn.get(c.id) ?? 0, '{n} project to update', '{n} projects to update') : t('Up to date'))}
            onChange={setOrg}
          />
        }
      />
      {error && !data ? <ErrorState message={error} onRetry={reload} /> : null}
      {loading && !data ? <LoadingState label={t('Comparing your projects')} /> : null}
      {data && counts ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('Find a project')} placeholder={t('Find a project')} className="w-full sm:w-72" />
            <Segmented
              label={t('Which projects to show')}
              value={show}
              onChange={setShow}
              options={[
                { value: 'behind', label: t('Need an update') },
                { value: 'all', label: t('All') },
              ]}
            />
            <span className="text-[13px] text-muted">
              {tp(counts.outdated, '{n} project has out-of-date agents', '{n} projects have out-of-date agents')} · {tp(counts.missing_skills, '{n} project is missing skills', '{n} projects are missing skills')}
            </span>
          </div>

          {visible.length || busy ? (
            <div className="sticky top-[68px] z-10 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-card border border-line bg-surface px-5 py-3 shadow-card">
              <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-lapis)]"
                  checked={allOn}
                  ref={(el) => {
                    if (el) el.indeterminate = chosen.length > 0 && !allOn;
                  }}
                  disabled={!!busy || !visible.length}
                  onChange={(e) => pick(visible, e.target.checked)}
                />
                {chosen.length ? t('{n} selected', { n: formatNumber(chosen.length) }) : t('Select all')}
              </label>
              <div className="ms-auto flex flex-wrap gap-2.5">
                <Button onClick={() => setAsking(true)} disabled={!!busy || !toInstall.length}>
                  {busy === 'skills' ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
                  {toInstall.length ? tp(toInstall.length, 'Install skills in {n} project', 'Install skills in {n} projects') : t('Install skills')}
                </Button>
                <Button variant="primary" onClick={() => void updateAgents()} disabled={!!busy || !toUpdate.length}>
                  <RefreshCw size={15} className={busy === 'agents' ? 'animate-spin' : undefined} aria-hidden="true" />
                  {toUpdate.length ? tp(toUpdate.length, 'Update agents in {n} project', 'Update agents in {n} projects') : t('Update agents')}
                </Button>
              </div>
            </div>
          ) : null}

          <div role="status" className={result ? undefined : 'sr-only'}>{result ? <ResultNote result={result} /> : null}</div>

          {groups.map((g) => (
            <Group key={g.org ?? ''} group={g} picked={picked} progress={progress} disabled={!!busy} old={data === before} onPick={pick} />
          ))}
          {groups.length ? null : (
            <Card>
              {q.trim() || org ? (
                <EmptyState title={show === 'behind' ? t('No project here needs an update') : t('No project matches')} />
              ) : (
                <EmptyState title={t('All projects are up to date')} icon={<CircleCheck size={22} className="text-malachite" aria-hidden="true" />}>
                  {t('When Deir is updated, the projects it would change are listed here.')}
                </EmptyState>
              )}
            </Card>
          )}
          <SourcesDialog open={asking} projects={toInstall} onClose={() => setAsking(false)} onConfirm={() => void installSkills()} />
        </>
      ) : null}
    </>
  );
}

function ResultNote({ result }: { result: Result }) {
  return (
    <div className="flex flex-col gap-1 rounded-card border border-line bg-surface px-5 py-3.5 text-sm shadow-card">
      <b className="font-semibold">
        {tp(result.updated, '{n} project done', '{n} projects done')}
        {result.failed ? <span className="text-ochre"> · {tp(result.failed, '{n} project failed', '{n} projects failed')}</span> : null}
      </b>
      {result.reopen.length ? <span>{t('Close and reopen the Claude Code sessions in {projects}, so they load the changes.', { projects: result.reopen.join(t(', ')) })}</span> : null}
      {result.backups ? (
        <span className="text-[13px] text-muted">
          {t('The files as they were are kept in')}{' '}
          <span className="font-mono text-xs [overflow-wrap:anywhere]" dir="ltr">
            {result.backups}
          </span>
        </span>
      ) : null}
    </div>
  );
}

function Group({ group, picked, progress, disabled, old, onPick }: { group: UpdateGroup; picked: ReadonlySet<string>; progress: Readonly<Record<string, Progress>>; disabled: boolean; old: boolean; onPick: (list: ProjectUpdate[], on: boolean) => void }) {
  const can = group.projects.filter(canPick);
  const on = can.length > 0 && can.every((p) => picked.has(updateKey(p)));
  const name = group.org === null ? t('Standalone projects') : group.name;
  return (
    <Card className="gap-2">
      <CardHeader
        title={name}
        note={tp(group.projects.length, '{n} project', '{n} projects')}
        action={
          can.length > 1 ? (
            <Button variant="link" className="text-[13px]" disabled={disabled} onClick={() => onPick(can, !on)} aria-label={`${on ? t('Clear all') : t('Select all')}: ${name}`}>
              {on ? t('Clear all') : t('Select all')}
            </Button>
          ) : undefined
        }
      />
      <ScrollBox label={t('Projects of {name}, scrolls', { name })} bleed>
        <ul className="m-0 list-none p-0">
          <Stepped items={group.projects}>{(p) => <Row key={p.id} p={p} on={picked.has(updateKey(p))} progress={progress[updateKey(p)]} disabled={disabled} old={old && progress[updateKey(p)]?.state === 'done'} onPick={(v) => onPick([p], v)} />}</Stepped>
        </ul>
      </ScrollBox>
    </Card>
  );
}

/** What an update does to the agents, in words: "adds Khepri · updates 5 agents · 2 other files". */
function changesLine(p: ProjectUpdate): string {
  const { added, updated, removed } = p.agents;
  const names = (list: string[]) => list.join(t(', '));
  const some = (list: string[], few: string, one: string, many: string) => (!list.length ? '' : list.length <= 3 ? t(few, { names: names(list) }) : tp(list.length, one, many));
  const parts = [
    some(added, 'adds {names}', 'adds {n} agent', 'adds {n} agents'),
    some(updated, 'updates {names}', 'updates {n} agent', 'updates {n} agents'),
    some(removed, 'removes {names}', 'removes {n} agent', 'removes {n} agents'),
  ].filter(Boolean);
  if (!parts.length) return tp(p.files.length, 'updates {n} Deir file', 'updates {n} Deir files');
  return parts.join(' · ');
}

const KIND = { add: 'Added', update: 'Changed', remove: 'Removed' } as const;

function Row({ p, on, progress, disabled, old, onPick }: { p: ProjectUpdate; on: boolean; progress: Progress | undefined; disabled: boolean; old: boolean; onPick: (on: boolean) => void }) {
  const box = `update-${updateKey(p)}`;
  return (
    <li className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-3 border-t border-line py-3">
      <span className="mt-0.5 flex size-[18px] items-center justify-center">
        {canPick(p) ? <input id={box} type="checkbox" className="size-4 accent-[var(--color-lapis)]" checked={on} disabled={disabled} onChange={(e) => onPick(e.target.checked)} aria-label={p.id} /> : null}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <Link to={paths.project(p.org, p.id)} className="font-mono text-[13px] font-semibold text-ink no-underline [overflow-wrap:anywhere] hover:text-lapis">
            {p.id}
          </Link>
          {p.open_sessions && p.files.length ? <Badge tone="live">{t('A session may be open')}</Badge> : null}
          <ProgressMark progress={progress} />
        </span>
        {old ? null : <Behind p={p} />}
        {isBehind(p) || progress ? null : <span className="text-[13px] text-muted">{t('Up to date')}</span>}
      </div>
    </li>
  );
}

/** What is behind in a project: its agents, with the files one by one, and its skills. */
function Behind({ p }: { p: ProjectUpdate }) {
  return (
    <>
      {p.error ? <span className="text-[13px] text-ochre">{t('Could not compare it: {reason}', { reason: p.error })}</span> : null}
      {p.files.length ? (
        <details className="text-[13px]">
          <summary className="cursor-pointer text-ink-2">{changesLine(p)}</summary>
          <ul className="m-0 mt-1.5 flex max-h-56 list-none flex-col gap-0.5 overflow-y-auto p-0">
            {p.files.map((f) => (
              <li key={f.path} className="flex gap-2 text-xs text-muted">
                <span className="w-16 flex-none">{t(KIND[f.kind])}</span>
                <span className="font-mono [overflow-wrap:anywhere]" dir="ltr">
                  {f.path}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {p.skills.length ? <span className="text-[13px] text-ink-2">{tp(p.skills.length, '{n} skill missing', '{n} skills missing')}</span> : null}
      {p.skills_held ? <span className="text-xs text-muted">{tp(p.skills_held, '{n} more skill waits for you on the project page', '{n} more skills wait for you on the project page')}</span> : null}
    </>
  );
}

function ProgressMark({ progress }: { progress: Progress | undefined }) {
  if (!progress) return null;
  if (progress.state === 'wait') return <span className="text-xs text-muted">{t('Next in line')}</span>;
  if (!('text' in progress)) return <LoaderCircle size={15} className="animate-spin text-lapis" aria-label={t('Working on it')} />;
  const ok = progress.state === 'done';
  const Icon = ok ? CircleCheck : CircleAlert;
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold ${ok ? 'text-malachite' : 'text-ochre'}`}>
      <Icon size={15} className="flex-none" aria-hidden="true" />
      <span className="[overflow-wrap:anywhere]">{progress.text}</span>
    </span>
  );
}

/** Before any download: where the skills come from. */
function SourcesDialog({ open, projects, onClose, onConfirm }: { open: boolean; projects: ProjectUpdate[]; onClose: () => void; onConfirm: () => void }) {
  const sources = skillSources(projects);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={t('Install skills from these sources?')}
      footer={
        <>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" onClick={onConfirm}>
            {tp(sources.length, 'Install from {n} source', 'Install from {n} sources')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="m-0">
          {t('Deir downloads these from GitHub. They are instructions written by other people that your agents will follow. Each one is scanned first, and a risky one is not installed.')}
        </p>
        <ScrollBox size="short" label={t('Skill sources, scrolls')}>
          <ul className="m-0 list-none p-0">
            {sources.map((s) => (
              <li key={s.source} className="flex flex-col gap-0.5 border-t border-line py-2.5">
                <span className="flex flex-wrap items-center gap-x-2.5">
                  <a href={`https://github.com/${s.source}`} target="_blank" rel="noreferrer" className="font-mono text-[13px] font-semibold [overflow-wrap:anywhere]" dir="ltr">
                    {s.source}
                    {s.refs.length === 1 ? `@${s.refs[0]}` : ''}
                  </a>
                  <span className="text-xs text-muted">{tp(s.projects, 'in {n} project', 'in {n} projects')}</span>
                </span>
                <span className="text-xs text-muted [overflow-wrap:anywhere]" dir="ltr">
                  {s.skills.join(', ')}
                </span>
              </li>
            ))}
          </ul>
        </ScrollBox>
        <p className="m-0 text-[13px] text-muted">{t('The skills are copied into each project and not committed. To get a pull request instead, install them from the project’s own page.')}</p>
      </div>
    </Dialog>
  );
}
