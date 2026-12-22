// Installing a project's skills from the dashboard: the panel (a side panel on a wide screen, a bottom sheet
// on a phone) that lists the skills, their source and version and the agents that use them, says how the
// install is saved (a branch with a pull request, or the changes left in the repo), and shows each skill as
// it installs; and the toast that says how it went. The project page's Skills card and the Skills page use it.
import { useEffect, useId, useRef, useState } from 'react';
import { Check, CircleCheck, GitPullRequest, HardDrive, LoaderCircle, X } from 'lucide-react';
import { AgentIcon, useDepartmentColour } from '../agents/AgentCard';
import { workApi, type SkillInstallItem, type SkillInstallJob, type SkillInstallState, type SkillBranchBlock, type SkillInstallProblem } from '../work/api';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { FormMessage } from '../ui/input';
import { errorMessage } from '../../lib/api';
import { formatNumber, t, tp } from '../../lib/i18n';
import { cn } from '../../lib/cn';

type Mode = 'branch' | 'local';

/** Waiting to install: new, or a newer version pinned. */
export function waiting(i: SkillInstallItem): boolean {
  return i.status === 'new' || i.status === 'update';
}

/** The status of one skill as a pill. */
export function InstallStatus({ status }: { status: SkillInstallItem['status'] }) {
  if (status === 'installed') return <Badge tone="done">{t('Installed')}</Badge>;
  if (status === 'in-pr') return <Badge tone="waiting">{t('In a pull request')}</Badge>;
  if (status === 'update') return <Badge className="border-line-strong bg-surface">{t('Update')}</Badge>;
  return <Badge tone="action">{t('New')}</Badge>;
}

/** The agents that use a skill, by their icons. */
export function AgentChips({ agents, size = 24 }: { agents: SkillInstallItem['agents']; size?: number }) {
  const colour = useDepartmentColour();
  if (!agents.length) return <span className="text-xs text-muted">{t('No agent here')}</span>;
  return (
    <span className="flex flex-wrap gap-1" aria-label={t('Used by {names}', { names: agents.map((a) => a.name).join(t(', ')) })}>
      {agents.map((a) => (
        <span key={a.role} title={a.name}>
          <AgentIcon role={a.role} colour={colour(a.department, a.department_index)} size={size} />
        </span>
      ))}
    </span>
  );
}

/** owner/repo@ref, kept left to right in Arabic. */
export function SourceLine({ item }: { item: Pick<SkillInstallItem, 'source' | 'ref'> }) {
  return (
    <span className="font-mono text-xs text-muted [overflow-wrap:anywhere]" dir="ltr">
      {item.source}
      {item.ref ? `@${item.ref}` : ''}
    </span>
  );
}

function saveLine(mode: Mode, gitExclude: boolean, project: string, block: SkillBranchBlock | null): string {
  if (gitExclude) return t('Stays on this computer: this repo keeps Deir’s files out of git.');
  if (mode === 'branch') return t('Opens a branch and a pull request in {project}', { project });
  const local = t('Leaves the changes in the repo, not committed');
  return block ? `${branchBlockText(block)} ${local}` : local;
}

/** Why a branch and pull request is not offered, in a sentence. */
export function branchBlockText(block: SkillBranchBlock): string {
  if (block === 'no_commit') return t('No pull request: this repo has no commit yet.');
  if (block === 'detached') return t('No pull request: this repo is not on a branch.');
  if (block === 'no_remote') return t('No pull request: this repo has no remote to push to.');
  return t('Stays on this computer: this repo keeps Deir’s files out of git.');
}

export function InstallSkillsPanel({
  open,
  org,
  project,
  state,
  initial,
  onClose,
  onFinished,
}: {
  open: boolean;
  org: string | null;
  project: string;
  state: SkillInstallState;
  /** The skills ticked when it opens (default: every one waiting). */
  initial?: string[];
  onClose: () => void;
  onFinished: (job: SkillInstallJob) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const rows = state.items.filter((i) => waiting(i) || initial?.includes(i.id));
  const modes = state.phone_modes;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<Mode>(modes[0] ?? 'local');
  const [choosing, setChoosing] = useState(false);
  const [job, setJob] = useState<SkillInstallJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = job?.status === 'running';

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setPicked(new Set(initial ?? rows.filter((r) => waiting(r)).map((r) => r.id)));
      setMode(modes[0] ?? 'local');
      setChoosing(false);
      setJob(null);
      setError(null);
      d.showModal();
    }
    if (!open && d.open) d.close();
    // Only on opening: the rows refresh while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Follow the install until it ends.
  useEffect(() => {
    if (!job || job.status !== 'running') return;
    const timer = window.setTimeout(() => {
      workApi
        .installJob(org, project, job.id)
        .then(({ job: next }) => {
          setJob(next);
          if (next.status !== 'running') onFinished(next);
        })
        .catch((e) => setError(errorMessage(e)));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [job, org, project, onFinished]);

  async function start(only?: string[], allow: string[] = []) {
    setError(null);
    try {
      const ids = only ?? rows.filter((r) => picked.has(r.id)).map((r) => r.id);
      const { job: started } = await workApi.installSkills(org, project, ids, mode, allow);
      setJob(started);
      // It can end before it starts (the repo cannot take a branch): report it like any finished install.
      if (started.status !== 'running') onFinished(started);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // Allowing a skill the scan stopped is a person's decision at the computer: a phone may not.
  const canAllow = state.can_install && state.phone_modes.includes('local');
  const allOn = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const count = rows.filter((r) => picked.has(r.id)).length;
  const order = job?.ids ?? [];
  const rowState = (id: string): 'done' | 'now' | 'wait' | null => {
    if (!job) return null;
    const at = order.indexOf(id);
    if (at < 0) return null;
    if (at < job.done) return 'done';
    return at === job.done && running ? 'now' : 'wait';
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!running) onClose();
      }}
      className={cn(
        'fixed m-0 max-h-none max-w-none flex-col border-line bg-surface p-0 text-ink shadow-card backdrop:bg-[rgba(15,17,21,0.45)] open:flex [&:not([open])]:hidden',
        // A bottom sheet on a phone, a side panel from the end edge on a wider screen.
        'inset-x-0 bottom-0 top-auto h-[85dvh] w-full rounded-t-[18px] border-t',
        'sm:inset-y-0 sm:end-0 sm:start-auto sm:h-dvh sm:w-[440px] sm:rounded-none sm:border-s sm:border-t-0',
      )}
    >
      <span aria-hidden="true" className="mx-auto mt-2 h-1 w-10 flex-none rounded-full bg-line-strong sm:hidden" />
      <div className="flex flex-none flex-col gap-0.5 border-b border-line px-5 pb-3 pt-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="m-0 font-sans text-[17px] font-semibold">
            {t('Install skills')}
          </h2>
          <Button variant="ghost" size="icon" className="size-8" onClick={onClose} disabled={running} aria-label={t('Close')}>
            <X size={18} />
          </Button>
        </div>
        <div className="flex items-center justify-between gap-3 text-[13px] text-muted">
          <span>{project}</span>
          {!job && rows.length ? (
            <Button variant="link" className="text-[13px]" onClick={() => setPicked(allOn ? new Set() : new Set(rows.map((r) => r.id)))}>
              {allOn ? t('Clear all') : t('Select all')}
            </Button>
          ) : null}
        </div>
      </div>

      <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto px-5 py-0">
        {rows.length ? null : <li className="py-6 text-center text-sm text-muted">{t('Every skill here is installed.')}</li>}
        {rows.map((r) => {
          const st = rowState(r.id);
          const box = `pick-${r.id}`;
          return (
            <li key={r.id} className="grid grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-x-3 border-b border-line py-2.5">
              <span className="mt-0.5 flex size-[18px] items-center justify-center">
                {st === 'done' ? (
                  <CircleCheck size={18} className="text-malachite" aria-label={t('Installed')} />
                ) : st === 'now' ? (
                  <LoaderCircle size={18} className="animate-spin text-lapis" aria-label={t('Installing')} />
                ) : (
                  <input
                    id={box}
                    type="checkbox"
                    className="size-4 accent-[var(--color-lapis)]"
                    checked={picked.has(r.id)}
                    disabled={!!job}
                    onChange={(e) => {
                      const next = new Set(picked);
                      if (e.target.checked) next.add(r.id);
                      else next.delete(r.id);
                      setPicked(next);
                    }}
                  />
                )}
              </span>
              <label htmlFor={box} className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <b className="font-semibold [overflow-wrap:anywhere]" dir="ltr">
                    {r.names.join(', ')}
                  </b>
                  {st === 'done' ? <InstallStatus status="installed" /> : <InstallStatus status={r.status} />}
                </span>
                <SourceLine item={r} />
                {r.problem && st !== 'done' ? <ProblemLine problem={r.problem} /> : null}
                {r.problem?.kind === 'flagged' && !job && canAllow ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-1 self-start"
                    onClick={(e) => {
                      e.preventDefault();
                      void start([r.id], r.problem?.flagged?.map((f) => f.name) ?? []);
                    }}
                  >
                    {t('I read it: install')}
                  </Button>
                ) : null}
              </label>
              <AgentChips agents={r.agents} />
            </li>
          );
        })}
      </ul>

      <div className="flex flex-none flex-col gap-3 border-t border-line px-5 py-3">
        {choosing ? (
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mb-1 text-xs font-semibold uppercase tracking-[0.05em] text-muted">{t('How to save')}</legend>
            {(['branch', 'local'] as const).map((m) => {
              const allowed = modes.includes(m);
              return (
                <label
                  key={m}
                  className={cn('flex gap-2.5 rounded-btn border px-3 py-2.5', mode === m ? 'border-lapis bg-lapis-bg' : 'border-line', allowed ? 'cursor-pointer' : 'opacity-55')}
                >
                  <input type="radio" name="install-mode" className="mt-1 accent-[var(--color-lapis)]" checked={mode === m} disabled={!allowed} onChange={() => setMode(m)} />
                  <span className="flex flex-col gap-0.5">
                    <b className="text-sm font-semibold">{m === 'branch' ? t('Branch and pull request') : t('Leave the changes in the repo')}</b>
                    <span className="text-xs text-muted">
                      {m === 'branch'
                        ? t('Works from your phone. You review and merge it on GitHub.')
                        : t('Not committed: you review them in git yourself. At the computer only.')}
                    </span>
                  </span>
                </label>
              );
            })}
            <div className="flex justify-end">
              <Button variant="primary" size="sm" onClick={() => setChoosing(false)}>
                {t('Done')}
              </Button>
            </div>
          </fieldset>
        ) : (
          <>
            <p className="m-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-ink-2">
              {state.git_exclude ? <HardDrive size={15} className="text-muted" aria-hidden="true" /> : <GitPullRequest size={15} className="text-muted" aria-hidden="true" />}
              <span>{saveLine(mode, state.git_exclude, project, state.branch_block)}</span>
              {modes.length > 1 && !job ? (
                <>
                  <span aria-hidden="true">·</span>
                  <Button variant="link" className="text-[13px]" onClick={() => setChoosing(true)}>
                    {t('Change')}
                  </Button>
                </>
              ) : null}
            </p>
            {error ? <FormMessage kind="error">{error}</FormMessage> : null}
            <div className="flex justify-end gap-2">
              <Button onClick={onClose} disabled={running}>
                {t('Cancel')}
              </Button>
              <Button variant="primary" onClick={() => void start()} disabled={!count || !!job || !state.can_install}>
                {running ? (
                  <>
                    <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
                    {t('Installing {done} of {total}…', { done: formatNumber(Math.min(job.done + 1, job.total)), total: formatNumber(job.total) })}
                  </>
                ) : (
                  <>
                    <Check size={15} aria-hidden="true" />
                    {tp(count, 'Install {n}', 'Install {n}')}
                  </>
                )}
              </Button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}

/** How an install went, at the bottom of the screen for a few seconds. */
export function InstallToast({ job, project, onClose }: { job: SkillInstallJob; project: string; onClose: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onClose, 12000);
    return () => window.clearTimeout(timer);
  }, [job, onClose]);
  const n = job.installed.length;
  const link = job.pr_url ?? job.compare_url;
  let text: string;
  const why = problemSummary(job.problems);
  if (job.status === 'failed' && !n) text = why || job.message || t('Nothing was installed.');
  else if (job.mode === 'branch' && job.pr_url) text = tp(n, 'Installed {n} skill · pull request opened in {project}', 'Installed {n} skills · pull request opened in {project}', { project });
  else if (job.mode === 'branch' && link) text = tp(n, 'Installed {n} skill on a branch · open its pull request on GitHub', 'Installed {n} skills on a branch · open its pull request on GitHub');
  else text = tp(n, 'Installed {n} skill', 'Installed {n} skills');
  if (why && n) text += ` · ${why}`;
  return (
    <div
      role="status"
      className="fixed bottom-5 start-1/2 z-50 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-3 rounded-btn bg-ink px-4 py-2.5 text-[13px] text-bg shadow-card rtl:translate-x-1/2"
    >
      {job.status === 'failed' && !n ? <X size={16} aria-hidden="true" /> : <CircleCheck size={16} className="flex-none text-malachite-bg" aria-hidden="true" />}
      <span>{text}</span>
      {link ? (
        <a href={link} target="_blank" rel="noreferrer" className="font-semibold text-lapis-bg">
          {t('Open')}
        </a>
      ) : null}
      <button type="button" onClick={onClose} className="cursor-pointer border-0 bg-transparent p-0 text-bg opacity-70" aria-label={t('Close')}>
        <X size={14} />
      </button>
    </div>
  );
}

/** The problems of an install, one line each, for the card under the list. */
export function installProblems(job: SkillInstallJob, items: SkillInstallItem[]): string | null {
  if (!job.problems.length) return null;
  const name = (id: string) => items.find((i) => i.id === id)?.names.join(', ') ?? id;
  return job.problems.map((p) => `${name(p.id)}: ${problemText(p)}`).join('\n');
}

/** Why these did not install, counted by reason, in one line. */
export function problemSummary(problems: SkillInstallProblem[]): string {
  const count = (k: SkillInstallProblem['kind']) => problems.filter((p) => p.kind === k).length;
  const parts: string[] = [];
  if (count('flagged')) parts.push(tp(count('flagged'), 'the scan stopped {n} until you read it', 'the scan stopped {n} until you read them'));
  if (count('template')) parts.push(tp(count('template'), '{n} comes with Laravel Boost', '{n} come with Laravel Boost'));
  if (count('other')) parts.push(tp(count('other'), '{n} could not install', '{n} could not install'));
  return parts.join(' · ');
}

/** Why one skill did not install, in a sentence. */
export function problemText(p: SkillInstallProblem): string {
  if (p.kind === 'flagged') return t('The scan stopped it: {findings}', { findings: (p.flagged ?? []).flatMap((f) => f.findings).join('; ') });
  if (p.kind === 'template') return t('Its package makes it in the project: in a Laravel app, run php artisan boost:install.');
  return p.message;
}

/** Why a skill did not install the last time, under its name. */
export function ProblemLine({ problem }: { problem: SkillInstallProblem }) {
  return (
    <span className={cn('text-xs', problem.kind === 'flagged' ? 'text-ochre' : 'text-muted')}>
      {problemText(problem)}
    </span>
  );
}
