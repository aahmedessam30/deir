// Settings (mockup: Settings.dc.html), full-width sections for this whole Deir install: appearance (this
// browser), how people reach this office (local mode or server mode, explained), the runtimes the agents
// run in, every budget in one table (Unlimited unless set), and where skills come from. A laptop links to a
// Deir server here (Server link); on the server, Devices lists the linked laptops.
import { ScrollBox, Stepped } from '../components/ui/scroll';
import { Laptop, Server } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { workApi, type BudgetPolicy } from '../components/work/api';
import { BudgetDialog } from '../components/work/BudgetEditor';
import { budgetLabel, ErrorState, LoadingState } from '../components/work/ui';
import { PageHeader } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Card } from '../components/ui/card';
import { useApi } from '../hooks/useApi';
import { useLocale } from '../hooks/useLocale';
import { useAuth } from '../auth/AuthProvider';
import { AgentVoice } from '../components/AgentVoice';
import { useTheme } from '../hooks/useTheme';
import { cn } from '../lib/cn';
import { formatNumber, t, type Locale } from '../lib/i18n';
import { paths } from '../lib/paths';
import type { ThemeChoice } from '../lib/theme';
import { rich } from '../lib/rich';
import { Segmented } from '../components/ui/segmented';
import { DevicesSection, ServerLinkSection } from '../components/settings/ServerLink';
import { DevicesOnline } from '../components/settings/DevicesOnline';
import { InstallApp } from '../components/pwa/InstallApp';
import { NotificationSettings } from '../components/pwa/NotificationSettings';
import { PairedPhones } from '../components/settings/PairedPhones';
import { useOnPhone } from '../pwa/notify';

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <Card className="gap-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 font-display text-xl leading-[26px]">{title}</h2>
        {note ? <p className="m-0 text-[13px] text-muted">{note}</p> : null}
      </div>
      {children}
    </Card>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line pt-4">
      <div className="flex min-w-[220px] flex-1 flex-col">
        <span className="font-semibold">{label}</span>
        {hint ? <span className="text-[13px] text-muted">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** setup: a sentence with the command in its {command} placeholder, so it translates as one string. */
const RUNTIME_INFO: Record<string, { name: string; what: string; setup: string; command: string }> = {
  'claude-code': { name: 'Claude Code', what: 'Primary. Horus lives here; hooks record approvals, events and spend.', setup: '{command} renders the agents and installs the hooks', command: 'deir sync' },
  codex: { name: 'Codex', what: 'For agents set to runtime: codex (none by default; every agent runs on Claude).', setup: '{command} renders AGENTS.md and the Codex prompts', command: 'deir sync' },
  generic: { name: 'Other agents via AGENTS.md', what: 'OpenCode, Cursor, Gemini CLI and others read the same instructions.', setup: "Add generic to a project's runtimes, then run {command}", command: 'deir sync' },
};

/** A translated sentence with a link in it: `{link}` in the text marks where the link goes. */
function WithLink({ text, to, label }: { text: string; to: string; label: string }) {
  const [before = '', after = ''] = t(text).split('{link}');
  return (
    <>
      {before}
      <Link to={to}>{t(label)}</Link>
      {after}
    </>
  );
}

export default function Settings() {
  const { choice, setChoice } = useTheme();
  const { locale, setLocale } = useLocale();
  const { user, mode: authMode } = useAuth();
  const settings = useApi(() => workApi.settings(), []);
  const runtimes = useApi(() => workApi.runtimes(), []);
  const budget = useApi(() => workApi.budget(), []);
  const [editing, setEditing] = useState<{ title: string; current: BudgetPolicy; save: (p: BudgetPolicy) => Promise<unknown>; note: string } | null>(null);
  // A paired phone cannot read the office settings (only the runtimes); it knows the mode from those or its sign-in status.
  const mode = settings.data?.mode ?? runtimes.data?.mode ?? authMode ?? undefined;
  const phone = useOnPhone(mode);

  const budgetRows = budget.data
    ? [
        ...budget.data.organizations.flatMap((o) => [
          { key: o.id, name: o.name, isOrg: true, kind: t('Organization'), policy: o.budget, can: o.can_manage_budget, save: (p: BudgetPolicy) => workApi.setOrgBudget(o.id, p), note: t('Covers the organization as a whole.') },
          ...o.projects.map((p) => ({
            key: `${o.id}/${p.id}`,
            name: p.id,
            isOrg: false,
            kind: t('{org} project', { org: o.name }),
            policy: p.budget,
            can: p.can_manage_budget,
            save: (x: BudgetPolicy) => workApi.setProjectBudget(p.org, p.id, x),
            note: t('This project only; the organization budget still applies.'),
          })),
        ]),
        ...[...budget.data.standalone, ...budget.data.shared].map((p) => ({
          key: `${p.org ?? ''}/${p.id}`,
          name: p.id,
          isOrg: false,
          kind: p.org ? t('{org} project', { org: p.org_name ?? p.org }) : t('Standalone project'),
          policy: p.budget,
          can: p.can_manage_budget,
          save: (x: BudgetPolicy) => workApi.setProjectBudget(p.org, p.id, x),
          note: p.org ? t('This project only.') : t('A standalone project has only this budget.'),
        })),
      ]
    : [];

  return (
    <>
      <PageHeader
        crumbs={[{ label: t('Workspace') }, { label: t('Settings') }]}
        title={t('Settings')}
        description={t('For this whole Deir install. Organization settings live on each organization.')}
      />

      <Section title={t('Appearance')} note={t('Applies to this browser only.')}>
        <Row label={t('Theme')} hint={t("System follows your computer's setting.")}>
          <Segmented<ThemeChoice>
            label={t('Theme')}
            value={choice}
            onChange={setChoice}
            options={[
              { value: 'light', label: t('Light') },
              { value: 'dark', label: t('Dark') },
              { value: 'system', label: t('System') },
            ]}
          />
        </Row>
        <Row label={t('Language')} hint={t('Arabic switches the dashboard to right to left. The agents talk to you in the same language.')}>
          <Segmented<Locale>
            label={t('Language')}
            value={locale}
            onChange={setLocale}
            options={[
              { value: 'en', label: 'English' },
              { value: 'ar', label: 'العربية' },
            ]}
          />
        </Row>
      </Section>

      <Section title={t('Phone app')} note={t('Use Deir like an app on your phone or computer. Applies to this device only.')}>
        <InstallApp mode={mode} phone={phone} />
      </Section>

      <Section title={t('Notifications')} note={t('For this device only.')}>
        <NotificationSettings mode={mode} phone={phone} />
      </Section>

      {mode === 'local' && !phone ? (
        <Section title={t('Phones')} note={t('Phones paired with this computer ("deir share"). Each one turns notifications on in Settings on the phone.')}>
          <PairedPhones />
        </Section>
      ) : null}

      <Section title={t('How the agents talk to you')} note={t('For every project on this machine.')}>
        <AgentVoice canEdit={mode === 'local' || Boolean(user?.workspaceOwner)} phone={phone} />
      </Section>

      <Section title={t('Sign-in')} note={t('How people reach this Deir.')}>
        {settings.error && !settings.data && !phone ? <ErrorState message={settings.error} onRetry={settings.reload} /> : null}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-4">
          <ModeCard
            icon={<Laptop size={20} aria-hidden="true" />}
            title={t('Local mode')}
            current={mode === 'local'}
            lines={[
              t('Only you, on this computer. No login screen: you are the workspace owner.'),
              t('The office listens on 127.0.0.1 only. Every API call carries the per-run token from the link "deir office" prints, so other websites in your browser cannot drive it.'),
              t('The token stays in this tab only. Reloading a page keeps working; a new tab needs the printed link again.'),
            ]}
            command="deir office"
          />
          {/* Server mode (sign-in, people, invites) comes with the v0.1.0 accounts phase: shown only on an office that runs it. */}
          {authMode === 'server' ? (
            <ModeCard
              icon={<Server size={20} aria-hidden="true" />}
              title={t('Server mode')}
              current={mode === 'server'}
              lines={[
                t('Your team signs in with email and password. Roles from Team apply: viewers read, members request, admins decide and swap skills, owners manage budgets and members.'),
                t("The first start prints a one-time setup link that creates the owner account. Sessions use a secure cookie, and every change must come from this office's own origin."),
                t('Run it behind HTTPS (a reverse proxy) when it is reachable from other machines.'),
              ]}
              command="deir office --mode server --host 0.0.0.0"
            />
          ) : null}
        </div>
        {authMode === 'server' ? (
          <p className="m-0 text-[13px] text-muted">
            {t('The mode is chosen when the office starts; stop it and start it again with the other command to switch. Both read the same files in DEIR_HOME.')}{' '}
            <WithLink text="Manage people on the {link} page." to={paths.team()} label="Team" />
          </p>
        ) : null}
      </Section>

      {mode === 'local' && user?.workspaceOwner && !phone ? <ServerLinkSection /> : null}
      {mode === 'server' && user ? <DevicesSection me={user.id} /> : null}
      {mode === 'server' && user ? (
        <Section title={t('Laptops online')} note={t('A laptop is online when the server heard from it in the last 2 minutes.')}>
          <DevicesOnline />
        </Section>
      ) : null}

      <Section title={t('Runtimes')} note={t('The coding tools your agents run inside. Claude Code comes first; the rest read AGENTS.md.')}>
        {runtimes.error && !runtimes.data ? <ErrorState message={runtimes.error} onRetry={runtimes.reload} /> : null}
        {runtimes.loading && !runtimes.data ? <LoadingState /> : null}
        {runtimes.data ? (
          <ScrollBox size="table" table className="-mx-5">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col" className="text-start">
                    {t('Runtime')}
                  </th>
                  <th scope="col" className="text-start">
                    {t('Agents on it')}
                  </th>
                  <th scope="col" className="text-start">
                    {t('Set up with')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {runtimes.data.runtimes.map((r) => {
                  const info = RUNTIME_INFO[r.id];
                  const names = [...new Set(r.agents.map((a) => a.name))];
                  return (
                    <tr key={r.id}>
                      <th scope="row">
                        <span className="flex flex-col gap-0.5">
                          <span className="flex items-center gap-2 font-semibold">
                            {info ? t(info.name) : r.id} {r.id === 'claude-code' ? <Badge>{t('Primary')}</Badge> : null}
                          </span>
                          <span className="text-xs text-muted">{info ? t(info.what) : null}</span>
                        </span>
                      </th>
                      <td className="text-[13px]">
                        {names.length ? (
                          `${formatNumber(names.length)} · ${names.slice(0, 6).join(t(', '))}${names.length > 6 ? `${t(', ')}…` : ''}`
                        ) : (
                          <span className="text-muted">{t('None')}</span>
                        )}
                      </td>
                      <td className="text-xs text-muted">
                        {info ? rich(t(info.setup), { command: <code dir="ltr">{info.command}</code> }) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollBox>
        ) : null}
      </Section>

      <Section title={t('Budgets')} note={t('Budgets are off unless you set one. Every organization and project starts Unlimited, and you can change it any time.')}>
        {budget.error && !budget.data ? <ErrorState message={budget.error} onRetry={budget.reload} /> : null}
        {budget.loading && !budget.data ? <LoadingState /> : null}
        {budget.data ? (
          budgetRows.length ? (
            <ScrollBox size="table" table className="-mx-5">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col" className="text-start">
                      {t('Organization or project')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Budget')}
                    </th>
                    <th scope="col">
                      <span className="sr-only">{t('Change')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <Stepped items={budgetRows} as="tr">{(r) => (
                    <tr key={r.key}>
                      <th scope="row" className="text-start">
                        <span className="flex flex-col">
                          <span dir={r.isOrg ? undefined : 'ltr'} className={cn('text-start font-semibold', !r.isOrg && 'font-mono text-[13px]')}>
                            {r.name}
                          </span>
                          <span className="text-xs text-muted">{r.kind}</span>
                        </span>
                      </th>
                      <td className="text-[13px]">{r.policy.mode === 'limited' ? budgetLabel(r.policy) : <span className="text-muted">{t('Unlimited · no limit')}</span>}</td>
                      <td className="text-end">
                        {r.can ? (
                          <button
                            type="button"
                            onClick={() => setEditing({ title: t('Budget of {name}', { name: r.name }), current: r.policy, save: r.save, note: r.note })}
                            className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-lapis"
                          >
                            {r.policy.mode === 'limited' ? t('Edit limit') : t('Set a limit')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  )}</Stepped>
                </tbody>
              </table>
            </ScrollBox>
          ) : (
            <p className="m-0 text-[13px] text-muted">{t('No organization or project yet.')}</p>
          )
        ) : null}
        <p className="m-0 text-[13px] text-muted">
          {t("When a limit is reached, the hooks pause that project's agents (a hard stop) and Horus asks you in chat to raise it for that day or month, or to wait.")}
        </p>
      </Section>

      <Section title={t('Skills registry sources')} note={t('Where the skills behind your capabilities come from. Every swap still needs a pinned ref, a hash, a scan and your approval.')}>
        {settings.data ? (
          settings.data.sources.length ? (
            <div
              role="region"
              tabIndex={0}
              aria-label={t('Skill sources, {n}, scrolls', { n: formatNumber(settings.data.sources.length) })}
              data-scrollbox="" className="relative -mx-5 max-h-[480px] overflow-auto overscroll-contain border-y border-line [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[1] [&_thead_th]:bg-surface"
            >
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col" className="text-start">
                      {t('Source')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Skills')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Projects')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Pinned')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <Stepped items={settings.data.sources} as="tr">{(s) => (
                    <tr key={s.source}>
                      <th scope="row" className="font-mono text-xs [overflow-wrap:anywhere]">
                        <bdi dir="ltr">{s.source}</bdi>
                      </th>
                      <td className="text-[13px]">{s.skills.join(t(', '))}</td>
                      <td className="text-[13px] text-muted">{s.projects.join(t(', '))}</td>
                      <td className="text-[13px]">
                        {s.unpinned ? (
                          <span className="text-gold-ink">{t('{pinned} of {total}', { pinned: formatNumber(s.pinned), total: formatNumber(s.pinned + s.unpinned) })}</span>
                        ) : (
                          <span className="text-malachite">{t('All')}</span>
                        )}
                      </td>
                    </tr>
                  )}</Stepped>
                </tbody>
              </table>
            </div>
          ) : (
            <p className="m-0 text-[13px] text-muted">{t('No project is set up yet, so no skill is bound.')}</p>
          )
        ) : null}
        <p className="m-0 text-[13px] text-muted">
          <WithLink text="Swap or add skills on the {link} page." to={paths.skills()} label="Skills" />
        </p>
      </Section>

      {editing ? (
        <BudgetDialog open onClose={() => setEditing(null)} title={editing.title} current={editing.current} note={editing.note} save={editing.save} onSaved={budget.reload} />
      ) : null}
    </>
  );
}

function ModeCard({ icon, title, current, lines, command }: { icon: ReactNode; title: string; current: boolean; lines: string[]; command: string }) {
  return (
    <div className={cn('flex flex-col gap-2.5 rounded-card border p-4', current ? 'border-ink-2 bg-surface' : 'border-line bg-subtle')}>
      <div className="flex items-center gap-2.5">
        <span className={current ? 'text-ink' : 'text-muted'}>{icon}</span>
        <span className="font-semibold">{title}</span>
        {current ? (
          <Badge className="ms-auto">
            {t('This office')}
          </Badge>
        ) : null}
      </div>
      <ul className="m-0 flex list-disc flex-col gap-1.5 ps-5 text-[13px] text-ink-2">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <code dir="ltr" className="self-start rounded-md bg-band px-2 py-1 text-xs">
        {command}
      </code>
    </div>
  );
}
