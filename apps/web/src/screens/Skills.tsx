// Skills registry (mockup: Skills.dc.html). Agents ask for a capability, not a skill. Each capability
// of a project is bound to one skill or to several used together (security-audit can hold Cloudflare,
// Anthropic, OWASP and Trail of Bits skills), each pinned to a reviewed ref with a content hash and a
// scan. Swapping or adding a skill writes the new binding as pending review and asks for a "skill"
// approval; nothing changes for the agents until it is approved. Refreshes live.
import { ScrollBox, Stepped } from '../components/ui/scroll';
import { ShieldCheck, ShieldAlert } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { ApprovalActions } from '../components/work/ApprovalActions';
import { workApi, type ApprovalRow, type CapabilityRow, type SkillInstallItem, type SkillRow, type SkillsProject } from '../components/work/api';
import { ColLabel, EmptyState, ErrorState, LoadingState, requesterLabel, shortHash, useLiveReload } from '../components/work/ui';
import { RepoSkills } from '../components/skills/RepoSkills';
import { SkillDiscovery } from '../components/skills/SkillDiscovery';
import { ProjectSkillsInstall } from '../components/skills/ProjectSkillsInstall';
import { PageHeader } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardHeader } from '../components/ui/card';
import { Dialog } from '../components/ui/dialog';
import { Field, FormMessage, Input, Select } from '../components/ui/input';
import { useApi } from '../hooks/useApi';
import { errorMessage } from '../lib/api';
import { relativeTime } from '../lib/format';
import { formatNumber, t, tp } from '../lib/i18n';
import { useAuth } from '../auth/AuthProvider';
import { PhoneNote } from '../components/PhoneNote';
import { toast } from '../lib/toast';

function keyOf(p: Pick<SkillsProject, 'org' | 'project'>): string {
  return `${p.org ?? ''}/${p.project}`;
}

type DialogState = { kind: 'swap'; cap: CapabilityRow } | { kind: 'add'; cap: CapabilityRow } | { kind: 'new' } | null;

export default function Skills() {
  const { data, error, loading, reload } = useApi(() => workApi.skills(), []);
  useLiveReload(reload, (e) => e.type === 'capability.swapped' || e.type.startsWith('approval.'));
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<DialogState>(null);
  const { phone } = useAuth();

  const projects = data?.projects ?? [];
  const wanted = params.get('project');
  const current = projects.find((p) => keyOf(p) === wanted) ?? projects[0];

  const caps = current?.capabilities ?? [];
  const skills = caps.flatMap((c) => c.skills);
  const pinned = skills.filter((s) => s.ref && s.ref !== 'to-pin').length;
  const hashIssues = current ? current.verify.changed.length + current.verify.rebound.length + current.verify.unlocked.length : 0;
  const swaps = current?.pending.length ?? 0;

  return (
    <>
      <PageHeader
        crumbs={[{ label: t('Workspace') }, { label: t('Skills') }]}
        title={t('Skills registry')}
        description={t('Agents ask for a capability, not a skill. Swap the skill behind it in one step: pinned version, content hash, security scan, your approval.')}
        actions={
          current?.can_swap && !phone ? (
            <Button variant="primary" onClick={() => setDialog({ kind: 'new' })}>
              {t('Add capability')}
            </Button>
          ) : undefined
        }
      />
      {error && !data ? <ErrorState message={error} onRetry={reload} /> : null}
      {loading && !data ? <LoadingState label={t('Loading skills')} /> : null}
      {data && !projects.length ? (
        <Card>
          <EmptyState title={t('No project to show')}>{t('Skills are bound per project. Set a project up with deir init and its capabilities appear here.')}</EmptyState>
        </Card>
      ) : null}
      {current ? (
        <>
          <div className="flex flex-wrap items-end gap-4">
            {projects.length > 1 ? (
              <div className="min-w-[260px]">
                <Field label={t('Project')}>
                  {({ id }) => (
                    <Select id={id} value={keyOf(current)} onChange={(e) => {
                      setParams({ project: e.target.value }, { replace: true });
                    }}>
                      {projects.map((p) => (
                        <option key={keyOf(p)} value={keyOf(p)}>
                          {p.org_name ? `${p.org_name} / ` : ''}
                          {p.project}
                          {p.pending.length ? ` (${tp(p.pending.length, '{n} waiting', '{n} waiting')})` : ''}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
            ) : null}
            <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
              <span>{tp(caps.length, '{n} capability', '{n} capabilities')}</span>
              <span>{tp(skills.length, '{pinned} of {n} skill pinned', '{pinned} of {n} skills pinned', { pinned: formatNumber(pinned) })}</span>
              <span className={hashIssues ? 'text-gold-ink' : 'text-malachite'}>{hashIssues ? tp(hashIssues, '{n} to review', '{n} to review') : t('All hashes verified')}</span>
              {swaps ? <span className="font-semibold text-gold-ink">{tp(swaps, '{n} swap waits on you', '{n} swaps wait on you')}</span> : null}
              {current.verify.flagged.length ? <span className="text-ochre">{t('Flagged by the scan: {skills}', { skills: current.verify.flagged.join(t(', ')) })}</span> : null}
              {current.installed ? (
                <span className={current.installed.changed.length || current.installed.missing.length ? 'text-ochre' : current.installed.sources_installed < current.installed.sources_planned ? 'text-gold-ink' : 'text-malachite'}>
                  {t('On disk: {skills} from {installed} of {sources}', {
                    skills: tp(current.installed.total, '{n} skill', '{n} skills'),
                    installed: formatNumber(current.installed.sources_installed),
                    sources: tp(current.installed.sources_planned, '{n} source', '{n} sources'),
                  })}
                  {current.installed.changed.length ? t('; changed since install: {skills}', { skills: current.installed.changed.join(t(', ')) }) : ''}
                  {current.installed.sources_installed < current.installed.sources_planned ? ` ${t('(install them in the list below)')}` : null}
                </span>
              ) : null}
            </p>
          </div>
          {current.can_swap ? <PhoneNote>{t('Swap, add and discover skills from the computer.')}</PhoneNote> : null}
          <ProjectSkillsInstall
            key={keyOf(current)}
            org={current.org}
            project={current.project}
            details={(item) => (
              <SkillDetails
                item={item}
                caps={caps}
                canSwap={current.can_swap && !phone}
                onSwap={(c) => setDialog({ kind: 'swap', cap: c })}
              />
            )}
          />
          <h2 className="m-0 mt-2 font-sans text-xs font-semibold uppercase tracking-[0.05em] text-muted">{t('Capabilities and versions')}</h2>
          <Card className="p-0">
            <ScrollBox size="table" table label={t('Skill registry, scrolls')}>
              {/* Wide enough that ids, sources and hashes keep their shape; narrower screens scroll it sideways. */}
              <table className="data-table min-w-[1120px]">
                <thead>
                  <tr>
                    <th scope="col" className="text-start">
                      {t('Capability')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Bound skill')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Source')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Pinned')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Content hash')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Scan')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Used by')}
                    </th>
                    <th scope="col" className="text-start">
                      {t('Status')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <Stepped items={caps} as="tr">{(c) => (
                    <CapabilityRows key={c.id} c={c} project={current} onSwap={() => setDialog({ kind: 'swap', cap: c })} onAdd={() => setDialog({ kind: 'add', cap: c })} onDecided={reload} />
                  )}</Stepped>
                  {!caps.length ? (
                    <tr>
                      <td colSpan={8} className="text-[13px] text-muted">
                        {t("No capability is used by this project's enabled agents.")}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </ScrollBox>
          </Card>
          {current.pending.length ? (
            <ScrollBox size="feed" label={t('Skill swaps waiting, scrolls')} className="-mx-1 flex flex-col gap-4 px-1 py-1">
              {current.pending.map((a) => (
                <SwapCompare key={a.id} a={a} onDone={reload} />
              ))}
            </ScrollBox>
          ) : null}
          <RepoSkills project={current} />
          {phone ? null : <SkillDiscovery key={keyOf(current)} project={current} onChanged={reload} />}
          <Card>
            <CardHeader title={t('One capability, several skills')} />
            <p className="m-0 max-w-[90ch] text-[13px] text-muted">
              {t(
                'A capability can hold several skills. For example security-audit can use a Cloudflare, an Anthropic, an OWASP and a Trail of Bits skill together: the security reviewer runs all of them and merges the findings, and a blocking finding from any one stops the item at the Definition of Done. Each skill keeps its own source, pinned ref, hash and scan, and each new one waits for your approval.',
              )}
            </p>
          </Card>
          {dialog ? (
            <SkillDialog
              state={dialog}
              project={current}
              onClose={() => setDialog(null)}
              onDone={(msg) => {
                setDialog(null);
                toast({ kind: 'success', text: msg });
                reload();
              }}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}

/** A skill's details on the Skills page: per capability it serves, the version, hash, scan, review and the swap. */
function SkillDetails({ item, caps, canSwap, onSwap }: { item: SkillInstallItem; caps: CapabilityRow[]; canSwap: boolean; onSwap: (c: CapabilityRow) => void }) {
  const rows = item.capabilities.flatMap((id) => {
    const c = caps.find((x) => x.id === id);
    if (!c) return [];
    const s = c.skills.find((x) => x.source && shortSource(x.source) === item.source) ?? c.skills[0];
    return s ? [{ c, s }] : [];
  });
  if (!rows.length) return <span className="text-xs text-muted">{t('No capability here uses it now.')}</span>;
  return (
    <dl className="m-0 grid gap-3">
      {rows.map(({ c, s }) => (
        <div key={c.id} className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px] sm:grid-cols-[repeat(5,auto)_1fr] sm:items-center">
          <div className="flex flex-col">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">{t('Capability')}</dt>
            <dd className="m-0 font-mono">
              <bdi dir="ltr">{c.id}</bdi>
            </dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">{t('Pinned')}</dt>
            <dd className="m-0 font-mono text-xs">{s.ref && s.ref !== 'to-pin' ? <bdi dir="ltr">{shortRef(s.ref)}</bdi> : <span className="text-gold-ink">{t('to pin')}</span>}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">{t('Content hash')}</dt>
            <dd className="m-0 font-mono text-xs">{s.sha256 ? <bdi dir="ltr">{shortHash(s.sha256)}</bdi> : <span className="text-muted">{t('none')}</span>}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">{t('Scan')}</dt>
            <dd className="m-0">
              <ScanCell s={s} />
            </dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">{t('Status')}</dt>
            <dd className="m-0">{reviewBadge(s.review)}</dd>
          </div>
          {canSwap ? (
            <div className="sm:justify-self-end">
              <Button size="sm" onClick={() => onSwap(c)}>
                {t('Swap')}
              </Button>
            </div>
          ) : null}
        </div>
      ))}
    </dl>
  );
}

function ScanCell({ s }: { s: SkillRow }) {
  if (!s.scan) return <span className="text-xs text-muted">{t('Not locked')}</span>;
  if (s.scan.status === 'flagged')
    return (
      <span className="inline-flex items-center gap-1 text-xs text-ochre" title={s.scan.findings.join('\n')}>
        <ShieldAlert size={14} aria-hidden="true" /> {tp(s.scan.findings.length, '{n} warning', '{n} warnings')}
      </span>
    );
  if (s.scan.status === 'clean')
    return (
      <span className="inline-flex items-center gap-1 text-xs text-malachite">
        <ShieldCheck size={14} aria-hidden="true" /> {t('Passed')}
      </span>
    );
  return <span className="text-xs text-muted">{s.hash_of === 'descriptor' ? t('Not scanned (no local copy)') : t('Not scanned')}</span>;
}

function reviewBadge(r: SkillRow['review']) {
  if (r === 'approved') return <Badge tone="done">{t('Active')}</Badge>;
  if (r === 'pending-review') return <Badge tone="waiting">{t('Waits on you')}</Badge>;
  if (r === 'rejected') return <Badge tone="danger">{t('Rejected')}</Badge>;
  return <Badge>{t('Not reviewed')}</Badge>;
}

function CapabilityRows({ c, project, onSwap, onAdd, onDecided }: { c: CapabilityRow; project: SkillsProject; onSwap: () => void; onAdd: () => void; onDecided: () => void }) {
  const { phone } = useAuth();
  const multi = c.skills.length > 1;
  return (
    <>
      {c.skills.map((s, i) => (
        <tr key={`${s.source ?? ''}#${s.skill}`} className={multi && i < c.skills.length - 1 ? '[&>*]:border-b-0' : undefined}>
          {i === 0 ? (
            <th scope="row" rowSpan={c.skills.length} className="align-top">
              <span className="flex flex-col gap-1">
                <span className="font-mono text-[13px] font-semibold">
                  <bdi dir="ltr">{c.id}</bdi>
                </span>
                {c.description ? <span className="max-w-[28ch] text-xs text-muted">{c.description}</span> : null}
                {multi ? <span className="text-xs text-ink-2">{tp(c.skills.length, '{n} skill together', '{n} skills together')}</span> : null}
                {c.via !== 'default' ? (
                  <span className="text-xs text-muted">{c.via === 'pin' ? t('Pinned for this project') : t('For {stack}', { stack: c.via.replace('stack:', '') })}</span>
                ) : null}
                {project.can_swap && !phone ? (
                  <span className="flex gap-3 pt-1">
                    <Button variant="link" onClick={onSwap} className="text-xs">
                      {t('Swap')}
                    </Button>
                    <Button variant="link" onClick={onAdd} className="text-xs">
                      {t('Add skill')}
                    </Button>
                  </span>
                ) : null}
              </span>
            </th>
          ) : null}
          <td className="min-w-[200px] max-w-[320px] font-mono text-[13px] [overflow-wrap:anywhere]">
            <bdi dir="ltr">{s.skill}</bdi>
          </td>
          <td className="text-xs text-muted" title={s.source ?? undefined}>
            {s.source ? <bdi dir="ltr">{shortSource(s.source)}</bdi> : t('local')}
          </td>
          <td className="whitespace-nowrap font-mono text-xs" title={s.ref ?? undefined}>
            {s.ref && s.ref !== 'to-pin' ? <bdi dir="ltr">{shortRef(s.ref)}</bdi> : <span className="text-gold-ink">{t('to pin')}</span>}
          </td>
          <td className="whitespace-nowrap font-mono text-xs" title={s.sha256}>
            {s.sha256 ? (
              <>
                <bdi dir="ltr">{shortHash(s.sha256)}</bdi> <span className="text-muted">{s.hash_of === 'content' ? '' : t('(ref)')}</span>
              </>
            ) : (
              <span className="text-muted">{t('none')}</span>
            )}
          </td>
          <td>
            <ScanCell s={s} />
          </td>
          {i === 0 ? (
            <td rowSpan={c.skills.length} className="align-top text-[13px]">
              {c.used_by.map((u) => u.name).join(t(', ')) || <span className="text-muted">{t('No enabled agent')}</span>}
            </td>
          ) : null}
          <td>
            <span className="flex flex-col items-start gap-1.5">
              {reviewBadge(s.review)}
              {i === 0
                ? c.pending.map((a) => (
                    <ApprovalActions key={a.id} approval={a} canDecide={a.canDecide} onDone={onDecided} approveLabel={t('Approve swap')} rejectLabel={t('Keep current')} />
                  ))
                : null}
            </span>
          </td>
        </tr>
      ))}
    </>
  );
}

/** "https://github.com/owner/repo(.git)" -> "owner/repo"; anything else as it is. */
function shortSource(source: string): string {
  return source.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
}

/** A full commit id -> its first 7 characters (the full one is in the cell's title); a tag or branch as it is. */
function shortRef(ref: string): string {
  return /^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref;
}

function skillsOf(v: unknown): { skill: string; source: string; ref: string }[] {
  if (!v || typeof v !== 'object') return [];
  const r = v as Record<string, unknown>;
  const one = (x: unknown) => {
    const m = (x ?? {}) as Record<string, unknown>;
    return { skill: String(m.skill ?? ''), source: String(m.source ?? ''), ref: String(m.ref ?? '') };
  };
  return Array.isArray(r.skills) ? r.skills.map(one) : [one(r)];
}

function SwapCompare({ a, onDone }: { a: ApprovalRow; onDone: () => void }) {
  const d = a.data ?? {};
  const before = skillsOf(d.previous);
  const after = skillsOf(d.next);
  const changed = Array.isArray(d.changed) ? (d.changed as unknown[]).map(String) : [];
  const fmt = (xs: { skill: string; source: string; ref: string }[]) =>
    xs.length
      ? xs.map((x) => {
          const pinnedRef = x.ref && x.ref !== 'to-pin' ? ` @ ${x.ref}` : '';
          return x.source ? t('{skill} from {source}', { skill: x.skill, source: x.source }) + pinnedRef : `${x.skill}${pinnedRef}`;
        })
      : [t('The default for the stack')];
  return (
    <Card>
      <CardHeader
        title={t('Swap waits on you')}
        note={`${t('{capability}: proposed by {who}', { capability: String(d.capability ?? a.ref ?? ''), who: requesterLabel(a.requested_by) })} · ${relativeTime(a.requested_at)}`}
      />
      <p className="m-0 font-semibold">{a.title}</p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-4">
        <div className="flex flex-col gap-1.5 rounded-btn border border-line bg-subtle p-3">
          <ColLabel>{t('Current')}</ColLabel>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 font-mono text-xs">
            {fmt(before).map((x) => (
              <li key={x}>
                <bdi>{x}</bdi>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-col gap-1.5 rounded-btn border border-gold-ink/40 bg-gold-bg p-3">
          <ColLabel>{t('Proposed')}</ColLabel>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 font-mono text-xs">
            {fmt(after).map((x) => (
              <li key={x}>
                <bdi>{x}</bdi>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {changed.length ? (
        <p className="m-0 text-[13px] text-muted">{t("New or changed: {skills}. Check each one's pinned ref, hash and scan in the table above.", { skills: changed.join(t(', ')) })}</p>
      ) : null}
      <p className="m-0 text-[13px] text-muted">
        {t('Approving binds the capability to the proposed skills for this project. Keeping the current one restores the binding it had. Rolling back later is one more swap.')}
      </p>
      <ApprovalActions approval={a} canDecide={a.canDecide} onDone={onDone} approveLabel={t('Approve swap')} rejectLabel={t('Keep current')} size="md" />
    </Card>
  );
}

function SkillDialog({ state, project, onClose, onDone }: { state: NonNullable<DialogState>; project: SkillsProject; onClose: () => void; onDone: (msg: string) => void }) {
  const cap = state.kind === 'new' ? null : state.cap;
  const [capId, setCapId] = useState('');
  const [description, setDescription] = useState('');
  const [member, setMember] = useState<string>('');
  const [skill, setSkill] = useState('');
  const [source, setSource] = useState('');
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
  }, [state]);

  const title =
    state.kind === 'swap' ? t('Swap the skill behind {capability}', { capability: cap?.id ?? '' }) : state.kind === 'add' ? t('Add a skill to {capability}', { capability: cap?.id ?? '' }) : t('Add capability');

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    const s = skill.trim();
    const src = source.trim();
    const r = ref.trim();
    if (!s) return setError(t('Name the skill.'));
    if (state.kind !== 'swap' && !src) return setError(t('Give the source (a git URL or owner/repo).'));
    if (state.kind === 'new' && (!/^[a-z0-9][a-z0-9._-]*$/.test(capId.trim()) || !description.trim())) return setError(t('Give the capability an id (lowercase, dots and dashes) and a description.'));
    const input = { skill: s, source: src, ...(r ? { ref: r } : {}) };
    setBusy(true);
    try {
      if (state.kind === 'add' && cap) await workApi.addSkill(project.org, project.project, cap.id, input);
      else if (state.kind === 'swap' && cap) await workApi.swapSkill(project.org, project.project, cap.id, { ...input, ...(member ? { member } : {}) });
      else await workApi.swapSkill(project.org, project.project, capId.trim(), { ...input, description: description.trim() });
      onDone(state.kind === 'add' ? t('Proposed. The new skill waits for a "skill" approval; Horus also asks in chat.') : t('Proposed. The change waits for a "skill" approval; Horus also asks in chat.'));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" onClick={() => submit()} disabled={busy}>
            {busy ? t('Proposing…') : t('Propose for approval')}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-3">
        {state.kind === 'new' ? (
          <>
            <Field label={t('Capability id')} hint={t('What agents ask for, e.g. security.audit')}>
              {({ id, describedBy }) => <Input id={id} aria-describedby={describedBy} value={capId} onChange={(e) => setCapId(e.target.value)} disabled={busy} dir="ltr" className="text-start" />}
            </Field>
            <Field label={t('Description')}>{({ id }) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} />}</Field>
          </>
        ) : null}
        {state.kind === 'swap' && cap && cap.skills.length > 1 ? (
          <Field label={t('Replace')} hint={t('One skill of the set, or the whole set with this one skill.')}>
            {({ id, describedBy }) => (
              <Select id={id} aria-describedby={describedBy} value={member} onChange={(e) => setMember(e.target.value)} disabled={busy}>
                <option value="">{t('The whole set')}</option>
                {cap.skills.map((s) => (
                  <option key={`${s.source ?? ''}#${s.skill}`} value={s.skill}>
                    {t('Only {skill}', { skill: s.skill })}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label={t('Skill')} hint={t('pack:skill or a skill name')}>
          {({ id, describedBy }) => (
            <Input id={id} aria-describedby={describedBy} value={skill} onChange={(e) => setSkill(e.target.value)} disabled={busy} placeholder="release-notes-writer" dir="ltr" className="text-start" />
          )}
        </Field>
        <Field label={t('Source')} hint={t('A git URL or owner/repo the skill comes from')}>
          {({ id, describedBy }) => (
            <Input id={id} aria-describedby={describedBy} value={source} onChange={(e) => setSource(e.target.value)} disabled={busy} placeholder="https://github.com/org/skills" dir="ltr" className="text-start" />
          )}
        </Field>
        <Field label={t('Pinned ref')} hint={t('A tag or commit you reviewed. Left empty it is recorded as “to pin”.')}>
          {({ id, describedBy }) => <Input id={id} aria-describedby={describedBy} value={ref} onChange={(e) => setRef(e.target.value)} disabled={busy} placeholder="v1.0.0" dir="ltr" className="text-start" />}
        </Field>
        <p className="m-0 text-xs text-muted">{t('The binding is written as pending review and an approval is requested. Agents keep the reviewed skills until you approve.')}</p>
        {error ? <FormMessage kind="error">{error}</FormMessage> : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
