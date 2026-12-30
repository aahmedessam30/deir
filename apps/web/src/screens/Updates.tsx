// Updates: every project on this computer whose agent files this version of Deir would change, or that misses
// skills, by organization. Pick projects, see what an update would do (files, skills to install and where they come
// from, leftovers to remove), and confirm: each project is then copied aside and brought up to date in one step, one
// at a time, so each row says how it went. A missing skill says why, and can be refused for good. At the computer
// only; a phone sees the counts on Home.
import { CircleAlert, CircleCheck, LoaderCircle, RefreshCw } from 'lucide-react';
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
import { workApi } from '../components/work/api';
import { EmptyState, ErrorState, LoadingState } from '../components/work/ui';
import { useApi } from '../hooks/useApi';
import { errorMessage, org as orgApi } from '../lib/api';
import { formatNumber, t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import { canPick, groupUpdates, isBehind, needsLook, skillSources, updateKey, type MissingInfo, type MissingReason, type ProjectUpdate, type UpdateGroup } from '../lib/updates';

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
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [asking, setAsking] = useState(false);
  // The list as it was before the last run: a project that ran hides what it said until the new list is here.
  const [before, setBefore] = useState<typeof data>();

  const projects = useMemo(() => data?.projects ?? [], [data]);
  // A project that just ran stays in view with how it went, although it is no longer behind.
  const ran = (p: ProjectUpdate) => !!progress[updateKey(p)];
  const groups = groupUpdates(show === 'all' ? projects : projects.filter((p) => needsLook(p) || ran(p)), { org, q });
  const visible = groups.flatMap((g) => g.projects).filter(canPick);
  const chosen = visible.filter((p) => picked.has(updateKey(p)));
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
  async function run(list: ProjectUpdate[], step: (p: ProjectUpdate) => Promise<{ text: string; ok: boolean; backup?: string | null }>) {
    setBusy(true);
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
    setBusy(false);
    setPicked(new Set());
    reload();
  }

  const update = ({ install, remove }: { install: boolean; remove: boolean }) => {
    setAsking(false);
    return run(chosen, async (p) => {
      const r = await updatesApi.apply(p.org, p.id, {
        install: install && p.can_install ? p.skills.map((s) => s.id) : [],
        remove: remove && p.can_install ? p.extra.map((e) => e.name) : [],
      });
      const text = [
        r.installed.length ? tp(r.installed.length, 'Installed {n} skill', 'Installed {n} skills') : '',
        r.removed.length ? tp(r.removed.length, 'Removed {n} skill', 'Removed {n} skills') : '',
        r.changed ? tp(r.changed, '{n} file updated', '{n} files updated') : '',
        problemSummary(r.problems),
      ].filter(Boolean);
      return { ok: true, text: text.join(' · ') || t('Already up to date'), backup: r.backup };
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
                  disabled={busy || !visible.length}
                  onChange={(e) => pick(visible, e.target.checked)}
                />
                {chosen.length ? t('{n} selected', { n: formatNumber(chosen.length) }) : t('Select all')}
              </label>
              <Button variant="primary" className="ms-auto" onClick={() => setAsking(true)} disabled={busy || !chosen.length}>
                <RefreshCw size={15} className={busy ? 'animate-spin' : undefined} aria-hidden="true" />
                {chosen.length ? tp(chosen.length, 'Update {n} project', 'Update {n} projects') : t('Update')}
              </Button>
            </div>
          ) : null}

          <div role="status" className={result ? undefined : 'sr-only'}>{result ? <ResultNote result={result} /> : null}</div>

          {groups.map((g) => (
            <Group key={g.org ?? ''} group={g} picked={picked} progress={progress} disabled={busy} old={data === before} onPick={pick} onChanged={reload} />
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
          {asking ? <PreviewDialog projects={chosen} onClose={() => setAsking(false)} onConfirm={(o) => void update(o)} /> : null}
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

function Group({ group, picked, progress, disabled, old, onPick, onChanged }: { group: UpdateGroup; picked: ReadonlySet<string>; progress: Readonly<Record<string, Progress>>; disabled: boolean; old: boolean; onPick: (list: ProjectUpdate[], on: boolean) => void; onChanged: () => void }) {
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
          <Stepped items={group.projects}>{(p) => <Row key={p.id} p={p} on={picked.has(updateKey(p))} progress={progress[updateKey(p)]} disabled={disabled} old={old && progress[updateKey(p)]?.state === 'done'} onPick={(v) => onPick([p], v)} onChanged={onChanged} />}</Stepped>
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

function Row({ p, on, progress, disabled, old, onPick, onChanged }: { p: ProjectUpdate; on: boolean; progress: Progress | undefined; disabled: boolean; old: boolean; onPick: (on: boolean) => void; onChanged: () => void }) {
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
        {old ? null : <Behind p={p} disabled={disabled} onChanged={onChanged} />}
        {isBehind(p) || progress ? null : <span className="text-[13px] text-muted">{t('Up to date')}</span>}
      </div>
    </li>
  );
}

/** What is behind in a project: its agents, with the files one by one, its skills, and what is left over. */
function Behind({ p, disabled, onChanged }: { p: ProjectUpdate; disabled: boolean; onChanged: () => void }) {
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  async function change(act: () => Promise<unknown>) {
    setSending(true);
    setError('');
    try {
      await act();
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }
  const off = disabled || sending;
  const refused = p.missing.filter((m) => m.reason === 'declined').length;
  const missing = p.missing.length - refused;
  return (
    <>
      {p.error ? <span className="text-[13px] text-ochre">{t('Could not compare it: {reason}', { reason: p.error })}</span> : null}
      {p.files.length ? (
        <details className="text-[13px]">
          <summary className="cursor-pointer text-ink-2">{changesLine(p)}</summary>
          <Files files={p.files} />
        </details>
      ) : null}
      {p.missing.length ? (
        <details className="text-[13px]">
          <summary className="cursor-pointer text-ink-2">
            {[missing ? tp(missing, '{n} skill missing', '{n} skills missing') : '', refused ? tp(refused, '{n} skill you do not want', '{n} skills you do not want') : ''].filter(Boolean).join(' · ')}
          </summary>
          <ul className="m-0 mt-1.5 flex max-h-72 list-none flex-col gap-2 overflow-y-auto p-0">
            {p.missing.map((m) => (
              <li key={`${m.id} ${m.name}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs text-muted">
                <span className="font-mono text-ink-2 [overflow-wrap:anywhere]" dir="ltr">
                  {m.name}
                </span>
                <span>
                  {t(REASON[m.reason])}
                  {m.agents.length ? ` · ${t('for {names}', { names: m.agents.join(t(', ')) })}` : ''}
                </span>
                {p.can_install && canRefuse(m) ? (
                  <Button variant="link" className="text-xs" disabled={off} aria-label={`${m.reason === 'declined' ? t('Offer it again') : t('I don’t want it')}: ${m.name}`} onClick={() => void change(() => workApi.declineSkills(p.org, p.id, [m.name], m.reason !== 'declined'))}>
                    {m.reason === 'declined' ? t('Offer it again') : t('I don’t want it')}
                  </Button>
                ) : null}
                {(m.findings ?? []).map((f) => (
                  <span key={f} className="basis-full font-mono [overflow-wrap:anywhere]" dir="ltr">
                    {f}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {p.extra.length ? (
        <span className="text-[13px] text-ink-2">
          {tp(p.extra.length, '{n} skill no longer used', '{n} skills no longer used')}:{' '}
          <span className="font-mono text-xs [overflow-wrap:anywhere]" dir="ltr">
            {p.extra.map((e) => e.name).join(', ')}
          </span>
        </span>
      ) : null}
      {p.catalog_only.length ? (
        <span className="flex flex-wrap items-baseline gap-x-3 text-[13px] text-ink-2">
          <span>
            {t('Uses only Deir’s skills for')} <bdi dir="ltr">{p.catalog_only.join(', ')}</bdi>
          </span>
          {p.can_install ? (
            <Button variant="link" className="text-[13px]" disabled={off} aria-label={`${t('Use the project’s skills too')}: ${p.id}`} onClick={() => void change(() => updatesApi.both(p.org, p.id))}>
              {t('Use the project’s skills too')}
            </Button>
          ) : null}
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="text-[13px] text-ochre">
          {error}
        </span>
      ) : null}
    </>
  );
}

const REASON: Record<MissingReason, string> = {
  'not-installed': 'not installed yet',
  scan: 'stopped by the security scan',
  template: 'its package makes it in the project',
  'not-in-source': 'not in its source any more',
  'own-folder': 'the project has a folder with this name',
  closed: 'closed to agents: only a person can run it',
  declined: 'you don’t want it here',
  'by-hand': 'to install by hand from its page',
  failed: 'the download failed the last time',
};

/** A skill a person may say no to, or take that back. One that is there but closed to agents is nothing to refuse. */
const canRefuse = (m: MissingInfo) => m.reason !== 'closed';

function Files({ files }: { files: ProjectUpdate['files'] }) {
  return (
    <ul className="m-0 mt-1.5 flex max-h-56 list-none flex-col gap-0.5 overflow-y-auto p-0">
      {files.map((f) => (
        <li key={f.path} className="flex gap-2 text-xs text-muted">
          <span className="w-16 flex-none">{t(KIND[f.kind])}</span>
          <span className="font-mono [overflow-wrap:anywhere]" dir="ltr">
            {f.path}
          </span>
        </li>
      ))}
    </ul>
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

/** Before anything is written: the files, the skills with their sources, and the leftovers, for the projects picked. */
function PreviewDialog({ projects, onClose, onConfirm }: { projects: ProjectUpdate[]; onClose: () => void; onConfirm: (o: { install: boolean; remove: boolean }) => void }) {
  const [install, setInstall] = useState(true);
  const [remove, setRemove] = useState(true);
  const may = projects.filter((p) => p.can_install);
  const sources = skillSources(may);
  const extra = may.filter((p) => p.extra.length);
  const filesOf = (p: ProjectUpdate) => (install && p.can_install ? p.files_after : p.files);
  const nothing = projects.every((p) => !filesOf(p).length) && !(install && sources.length) && !(remove && extra.length);
  const box = 'mt-0.5 size-4 flex-none accent-[var(--color-lapis)]';
  return (
    <Dialog
      open
      onClose={onClose}
      wide
      title={tp(projects.length, 'Update {n} project?', 'Update {n} projects?')}
      footer={
        <>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" disabled={nothing} onClick={() => onConfirm({ install: install && sources.length > 0, remove: remove && extra.length > 0 })}>
            {t('Update')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="m-0">{t('The files that change are copied aside first.')}</p>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {projects.map((p) => (
            <li key={updateKey(p)} className="text-[13px]">
              <details>
                <summary className="cursor-pointer">
                  <span className="font-mono font-semibold" dir="ltr">
                    {p.id}
                  </span>{' '}
                  <span className="text-muted">{tp(filesOf(p).length, '{n} Deir file changes', '{n} Deir files change')}</span>
                </summary>
                <Files files={filesOf(p)} />
              </details>
            </li>
          ))}
        </ul>
        {sources.length ? (
          <div className="flex flex-col gap-2">
            <label className="flex cursor-pointer items-start gap-2.5 font-semibold">
              <input type="checkbox" className={box} checked={install} onChange={(e) => setInstall(e.target.checked)} />
              {tp(sources.length, 'Install the missing skills, from {n} source', 'Install the missing skills, from {n} sources')}
            </label>
            <p className="m-0 text-[13px] text-muted">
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
        ) : null}
        {extra.length ? (
          <div className="flex flex-col gap-2">
            <label className="flex cursor-pointer items-start gap-2.5 font-semibold">
              <input type="checkbox" className={box} checked={remove} onChange={(e) => setRemove(e.target.checked)} />
              {t('Remove the skills that are no longer used')}
            </label>
            <p className="m-0 text-[13px] text-muted">{t('Deir installed these. A skill that is in git, that you edited or that you chose is never on this list.')}</p>
            <ul className="m-0 flex max-h-40 list-none flex-col gap-1 overflow-y-auto p-0">
              {extra.map((p) => (
                <li key={updateKey(p)} className="font-mono text-xs [overflow-wrap:anywhere]" dir="ltr">
                  <b>{p.id}</b>: {p.extra.map((e) => e.name).join(', ')}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
