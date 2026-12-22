// The project's skills at a glance: what each agent loads from the start (up to three each, the same choice
// the agent files get), that every installed skill is on call, and the optional skills with their switch.
// Only the per-agent list scrolls; the card grows with its content.
import { useState } from 'react';
import { Link } from 'react-router';
import { AgentIcon, useDepartmentColour } from '../agents/AgentCard';
import { errorMessage } from '../../lib/api';
import { formatNumber, intlLocale, t, tp } from '../../lib/i18n';
import { dateTime } from '../../lib/format';
import { roleLabel } from '../../lib/labels';
import { paths } from '../../lib/paths';
import { rich } from '../../lib/rich';
import { useApi } from '../../hooks/useApi';
import { workApi, type ProjectSkillsCard } from '../work/api';
import { Badge } from '../ui/badge';
import { Card, CardHeader } from '../ui/card';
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
  const n = data.installed_count;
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
                    <div key={s.name} className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 sm:grid-cols-[96px_minmax(0,13rem)_minmax(0,1fr)_auto]">
                      <Badge tone={s.installed ? 'action' : 'neutral'} className="h-5 justify-center font-normal text-[11px]">
                        {s.installed ? t('Loaded') : t('After install')}
                      </Badge>
                      <span className="truncate font-semibold" dir="ltr">{s.name}</span>
                      <span className="hidden truncate font-mono text-xs text-muted sm:block" dir="ltr">
                        {s.source ? `${s.source}${s.ref ? `@${s.ref}` : ''}` : t('this repo')}
                      </span>
                      <span className={s.installed ? 'text-end text-xs text-malachite' : 'text-end text-xs text-gold-ink'}>{s.installed ? t('Installed') : t('Not installed')}</span>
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
      {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
      <p className="m-0 text-xs text-muted">
        {rich(t('Changes apply after {command} in your terminal. Agents can’t add or turn on skills.'), { command: <code>deir skills install --yes</code> })}
        {data.can_switch ? null : ` ${t('Only the owner or an admin switches these, at the computer.')}`}
      </p>
    </Card>
  );
}
