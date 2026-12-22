// The project's skills at a glance: what waits to be installed (with the install panel), what each agent loads
// from the start (up to three each, the same choice the agent files get), that every installed skill is on
// call, and the optional skills with their switch. Only the per-agent list scrolls; the card grows with it.
import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle, Sparkles, Wrench } from 'lucide-react';
import { Link } from 'react-router';
import { AgentIcon, useDepartmentColour } from '../agents/AgentCard';
import { errorMessage } from '../../lib/api';
import { formatNumber, intlLocale, t, tp } from '../../lib/i18n';
import { dateTime } from '../../lib/format';
import { roleLabel } from '../../lib/labels';
import { paths } from '../../lib/paths';
import { useApi } from '../../hooks/useApi';
import { workApi, type MissingStackTool, type ProjectSkillsCard, type SkillInstallJob } from '../work/api';
import { InstallSkillsPanel, InstallToast, branchBlockText, installProblems, waiting } from '../skills/InstallSkills';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Card, CardHeader } from '../ui/card';
import { CopyLine } from '../ui/copy-line';
import { FormMessage } from '../ui/input';
import { ScrollBox } from '../ui/scroll';
import { Switch } from '../ui/switch';

/** Names of the optional capabilities: what it does, and the skill behind it. */
const OPTIONAL_LABELS: Record<string, [string, string]> = {
  'lean-build': ['Lean build', 'Ponytail'],
  'lean-review': ['Lean review', 'Ponytail review'],
  'terse-output': ['Short replies', 'caveman'],
};

function installedWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  if (d.toDateString() !== new Date().toDateString()) return dateTime(iso);
  return t('today {time}', { time: d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' }) });
}

function Section({ title, note }: { title: string; note?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h3 className="m-0 font-sans text-xs font-semibold uppercase tracking-[0.05em] text-muted">{title}</h3>
      {note ? <span className="text-xs font-semibold uppercase tracking-[0.05em] text-muted">{note}</span> : null}
    </div>
  );
}

export function SkillsCard({ org, project }: { org: string | null; project: string }) {
  const { data, error, reload } = useApi(() => workApi.skillsCard(org, project), [org, project]);
  if (!data) return error ? <Card><CardHeader title={t('Skills')} /><p className="m-0 text-[13px] text-muted">{error}</p></Card> : null;
  return <SkillsCardBody data={data} org={org} project={project} reload={reload} />;
}

function SkillsCardBody({ data, org, project, reload }: { data: ProjectSkillsCard; org: string | null; project: string; reload: () => void }) {
  const colour = useDepartmentColour();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [panel, setPanel] = useState(false);
  const [toast, setToast] = useState<SkillInstallJob | null>(null);
  const n = data.installed_count;
  const install = data.install;
  const pending = install.items.filter(waiting);
  const inPr = new Set(install.items.filter((i) => i.status === 'in-pr').flatMap((i) => i.names));
  const running = install.running;
  // An install started elsewhere (another tab, the phone): follow it until it ends.
  useEffect(() => {
    if (!running || panel) return;
    const timer = window.setTimeout(reload, 1500);
    return () => window.clearTimeout(timer);
  }, [running, panel, reload]);
  const finished = useCallback(
    (job: SkillInstallJob) => {
      setPanel(false);
      setToast(job);
      const problems = installProblems(job, install.items);
      setMsg(problems ? { kind: 'error', text: problems } : null);
      reload();
    },
    [install.items, reload],
  );
  const closeToast = useCallback(() => setToast(null), []);
  const sub = [
    tp(n, '{n} skill installed in this project', '{n} skills installed in this project'),
    t('each pinned to a fixed version'),
    ...(data.last_installed_at ? [t('last installed {when}', { when: installedWhen(data.last_installed_at) })] : []),
  ].join(' · ');

  async function flip(cap: string, label: string, on: boolean) {
    setBusy(cap);
    setMsg(null);
    try {
      await workApi.setOptionalSkill(org, project, cap, on);
      setMsg({ kind: 'success', text: on ? t('{name} is on for this project.', { name: label }) : t('{name} is off for this project.', { name: label }) });
      reload();
    } catch (e) {
      setMsg({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader
        title={t('Skills')}
        note={sub}
        action={
          <Link to={`${paths.skills()}?project=${encodeURIComponent(`${org ?? ''}/${project}`)}`} className="text-[13px] font-semibold no-underline">
            {t('Manage on the Skills page')} <span aria-hidden="true" className="inline-block rtl:-scale-x-100">→</span>
          </Link>
        }
      />

      {running && !panel ? (
        <div className="flex items-center gap-2 rounded-btn bg-lapis-bg px-3 py-2.5 text-sm" role="status">
          <LoaderCircle size={16} className="animate-spin text-lapis" aria-hidden="true" />
          {t('Installing {done} of {total}…', { done: formatNumber(Math.min(running.done + 1, running.total)), total: formatNumber(running.total) })}
        </div>
      ) : pending.length ? (
        <div className="flex flex-col items-stretch gap-2.5 rounded-btn bg-lapis-bg px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <span className="flex items-start gap-2 text-sm">
            <Sparkles size={16} className="mt-0.5 flex-none text-lapis" aria-hidden="true" />
            {tp(pending.length, '{n} skill is new or updated since the last install', '{n} skills are new or updated since the last install')}
          </span>
          {install.can_install ? (
            <Button variant="primary" size="sm" onClick={() => setPanel(true)}>
              {t('Review and install')}
            </Button>
          ) : install.branch_block && !install.phone_modes.length ? (
            <span className="text-xs text-muted">{`${branchBlockText(install.branch_block)} ${t('Install them at the computer.')}`}</span>
          ) : (
            <span className="text-xs text-muted">{t('The owner or an admin installs them.')}</span>
          )}
        </div>
      ) : null}
      {install.missing_tools.map((m) => (
        <MissingTool key={`${m.stack}:${m.name}`} tool={m} />
      ))}
      {install.pr ? (
        <p className="m-0 flex flex-wrap items-center gap-x-2 text-[13px] text-ink-2">
          {tp(install.items.filter((i) => i.status === 'in-pr').length, '{n} skill waits in an open pull request: it arrives when you merge and pull.', '{n} skills wait in an open pull request: they arrive when you merge and pull.')}
          <a href={install.pr.url} target="_blank" rel="noreferrer" className="font-semibold">
            {t('Open')}
          </a>
        </p>
      ) : null}

      <Section title={t('Loaded from the start, by agent (up to {n} each)', { n: formatNumber(data.max_per_agent) })} note={tp(data.agents.length, '{n} agent', '{n} agents')} />
      <ScrollBox size="short" label={t('Skills loaded from the start, scrolls')} className="rounded-btn border border-line px-3">
        <ul className="m-0 list-none p-0">
          {data.agents.map((a) => (
            <li key={a.role} className="flex gap-3 border-t border-line py-2.5 first:border-t-0">
              <AgentIcon role={a.role} colour={colour(a.department, a.department_index)} size={32} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="font-semibold">
                  {a.name} <span className="font-normal text-muted">· {roleLabel(a.role)}</span>
                </span>
                {a.skills.length ? (
                  a.skills.map((s) => (
                    <div key={s.name} className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-2.5 gap-y-0.5 sm:grid-cols-[96px_minmax(0,13rem)_minmax(0,1fr)_auto]">
                      <Badge tone={s.installed ? 'action' : 'neutral'} className="h-5 justify-center font-normal text-[11px]">
                        {s.installed ? t('Loaded') : t('After install')}
                      </Badge>
                      {/* On a phone the name has a line of its own, whole; the badge and the status share the line above. */}
                      <span className="col-span-2 row-start-2 min-w-0 font-semibold [overflow-wrap:anywhere] sm:col-span-1 sm:row-start-auto" dir="ltr">{s.name}</span>
                      {s.source ? (
                        <span className="hidden truncate font-mono text-xs text-muted sm:block" dir="ltr">
                          {`${s.source}${s.ref ? `@${s.ref}` : ''}`}
                        </span>
                      ) : (
                        <span className="hidden truncate text-xs text-muted sm:block">{t('this repo')}</span>
                      )}
                      <span className={`col-start-2 row-start-1 text-end text-xs sm:col-start-auto sm:row-start-auto ${s.installed ? 'text-malachite' : 'text-gold-ink'}`}>
                        {s.installed ? t('Installed') : inPr.has(s.name) ? t('In a pull request') : t('Not installed')}
                      </span>
                    </div>
                  ))
                ) : (
                  <span className="text-xs text-muted">{t('No skill loaded from the start.')}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </ScrollBox>

      <Section title={t('On call')} />
      <p className="m-0 rounded-btn border border-line bg-subtle px-3 py-2.5 text-[13px] text-ink-2">
        {tp(n, 'Any agent here can call the installed skill when it needs it. It costs tokens only when used.', 'Any agent here can call any of the {n} installed skills when it needs one. It costs tokens only when used.')}
      </p>

      <Section title={t('Optional')} />
      <ul className="m-0 list-none p-0">
        {data.optional.map((o) => {
          const [name, skill] = OPTIONAL_LABELS[o.id] ?? [o.id, o.skills.join(', ')];
          const label = t(name);
          return (
            <li key={o.id} className="flex items-center justify-between gap-4 border-t border-line py-2 first:border-t-0">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                  <b className="font-semibold">{label}</b>
                  <span className="text-muted" dir="auto">· {OPTIONAL_LABELS[o.id] ? t(skill) : skill}</span>
                  <span className="rounded-full border border-line px-1.5 text-[11px] text-muted">{o.on_by_default ? t('On by default') : t('Off by default')}</span>
                </span>
                <span className="text-xs text-muted">
                  {o.used_by.length ? t('Used by {names}', { names: o.used_by.map((a) => a.name).join(t(', ')) }) : t('No agent here uses it.')}
                </span>
              </div>
              <Switch
                on={o.on}
                disabled={!data.can_switch || busy !== null}
                label={o.on ? t('Switch {name} off', { name: label }) : t('Switch {name} on', { name: label })}
                onChange={(on) => void flip(o.id, label, on)}
              />
            </li>
          );
        })}
      </ul>
      {msg ? <FormMessage kind={msg.kind}><span className="whitespace-pre-line">{msg.text}</span></FormMessage> : null}
      <p className="m-0 text-xs text-muted">
        {t('A skill you switch on waits above until you install it. Agents can’t add or turn on skills.')}
        {data.can_switch ? null : ` ${t('Only the owner or an admin switches these, at the computer.')}`}
      </p>
      <InstallSkillsPanel open={panel} org={org} project={project} state={install} onClose={() => setPanel(false)} onFinished={finished} />
      {toast ? <InstallToast job={toast} project={project} onClose={closeToast} /> : null}
    </Card>
  );
}

/** A tool the stack expects that the project lacks: why it matters, and the commands to run in the project. */
function MissingTool({ tool }: { tool: MissingStackTool }) {
  const vars = { tool: tool.name, stack: tool.stack_label };
  return (
    <div className="flex flex-col gap-2 rounded-btn border border-line px-3 py-2.5">
      <span className="flex items-start gap-2 text-sm font-semibold">
        <Wrench size={16} className="mt-0.5 flex-none text-ochre" aria-hidden="true" />
        {t('{tool} is not in this project', vars)}
      </span>
      <p className="m-0 text-[13px] text-ink-2">
        {tool.skills
          ? tp(tool.skills, 'This {stack} project expects {tool}, and {n} of its skills comes with it.', 'This {stack} project expects {tool}, and {n} of its skills come with it.', vars)
          : t('This {stack} project expects {tool}, and its skills come with it.', vars)}{' '}
        {tool.ready ? t('Run these in the project:') : t('Once the {stack} app is in the repository, run these in it:', vars)}
      </p>
      {tool.commands.map((c) => (
        <CopyLine key={c} text={c} />
      ))}
      <p className="m-0 text-xs text-muted">{t('Deir does not run them: they change files in the project, so review the diff before you commit.')}</p>
    </div>
  );
}
