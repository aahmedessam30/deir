// Skill discovery on the Skills page: search public registries for the project's stack and staffed roles,
// read what was found, and accept a skill into a capability (it then waits for a "skill" approval like any
// swap). Skills come only from allowed sources: the catalog's own, plus the ones the workspace owner adds.
import { ExternalLink, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { workApi, type SkillProposal, type SkillsProject } from '../work/api';
import { EmptyState } from '../work/ui';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardHeader, CardRow } from '../ui/card';
import { Field, FormMessage, Input, Select } from '../ui/input';
import { useApi } from '../../hooks/useApi';
import { errorMessage } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { formatNumber, t, tp } from '../../lib/i18n';

function projectKey(p: Pick<SkillsProject, 'org' | 'project'>): string {
  return p.org ? `${p.org}/${p.project}` : p.project;
}

/** https://github.com/owner/repo, nothing after the repo but an optional .git or slash. */
const GITHUB_REPO = /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]+?(?:\.git)?\/?$/;

export function SkillDiscovery({ project, onChanged }: { project: SkillsProject; onChanged: () => void }) {
  const data = useApi(() => workApi.discovery(), []);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [accepting, setAccepting] = useState<string | null>(null);
  const key = projectKey(project);
  const allowed = new Set((data.data?.sources ?? []).map((s) => s.url));
  const proposals = (data.data?.proposals ?? []).filter((p) => p.projects.includes(key)).sort((a, b) => Number(a.status !== 'proposed') - Number(b.status !== 'proposed'));
  const open = proposals.filter((p) => p.status === 'proposed').length;

  async function search() {
    setBusy(true);
    setMsg(null);
    try {
      const run = await workApi.discover(project.org, project.project);
      setMsg({
        kind: run.errors.length && !run.found.length ? 'error' : 'success',
        text: `${tp(run.found.length, 'Searched for {queries}: {n} source found.', 'Searched for {queries}: {n} sources found.', { queries: run.queries.join(t(', ')) })}${run.errors.length ? ` ${run.errors.join('; ')}` : ''}`,
      });
      data.reload();
    } catch (e) {
      setMsg({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  async function reject(p: SkillProposal) {
    setMsg(null);
    try {
      await workApi.rejectProposal(p.id);
      data.reload();
    } catch (e) {
      setMsg({ kind: 'error', text: errorMessage(e) });
    }
  }

  return (
    <CardRow min={520}>
      <Card>
        <CardHeader
          title={t('Discover skills')}
          note={`${t("Searches public skill registries for this project's stack and roles.")}${open ? ` ${tp(open, '{n} waiting for you.', '{n} waiting for you.')}` : ''}`}
          action={
            project.can_swap ? (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void search()}>
                <Search size={14} aria-hidden="true" /> {busy ? t('Searching…') : t('Search registries')}
              </Button>
            ) : undefined
          }
        />
        {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
        {data.error ? <FormMessage kind="error">{data.error}</FormMessage> : null}
        {data.data && !proposals.length ? (
          <EmptyState title={t('Nothing found yet')}>{t('Search the registries. Results are only proposals: nothing is used until you accept it and approve the swap.')}</EmptyState>
        ) : null}
        {proposals.length ? (
          <ul role="region" tabIndex={0} data-scrollbox="" aria-label={t('Proposals, scrolls')} className="relative m-0 flex max-h-[420px] list-none flex-col overflow-y-auto overscroll-contain border-y border-line p-0">
            {proposals.map((p) => (
              <li key={p.id} className="flex flex-col gap-1.5 border-t border-line py-2.5 first:border-t-0">
                <div className="flex flex-wrap items-center gap-2">
                  <a href={p.source} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-semibold no-underline">
                    {p.name} <ExternalLink size={12} aria-hidden="true" />
                  </a>
                  {p.stars !== undefined ? <span className="text-xs text-muted">★ {formatNumber(p.stars)}</span> : null}
                  {p.license ? <Badge>{p.license}</Badge> : <Badge tone="danger">{t('No license')}</Badge>}
                  {allowed.has(p.source) ? <Badge tone="done">{t('Allowed source')}</Badge> : <Badge tone="waiting">{t('Source not allowed')}</Badge>}
                  <span className="ms-auto">
                    {p.status === 'proposed' ? null : <Badge tone={p.status === 'accepted' ? 'action' : 'neutral'}>{p.status === 'accepted' ? t('Accepted into {capability}', { capability: p.capability ?? '' }) : t('Rejected')}</Badge>}
                  </span>
                </div>
                {p.description ? <p className="m-0 text-[13px] text-ink-2">{p.description}</p> : null}
                <span className="text-xs text-muted">
                  {t('Found for {queries} via {registries}', { queries: p.queries.map((x) => `“${x}”`).join(t(', ')), registries: p.registries.join(t(', ')) })}
                  {p.updated_at ? ` · ${t('updated {when}', { when: relativeTime(p.updated_at) })}` : ''}
                </span>
                {p.status === 'proposed' && project.can_swap ? (
                  accepting === p.id ? (
                    <AcceptForm
                      p={p}
                      project={project}
                      allowed={allowed.has(p.source)}
                      onCancel={() => setAccepting(null)}
                      onDone={(text) => {
                        setAccepting(null);
                        setMsg({ kind: 'success', text });
                        data.reload();
                        onChanged();
                      }}
                    />
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => setAccepting(p.id)}>
                        {t('Use in a capability')}
                      </Button>
                      {data.data?.can_manage_sources ? (
                        <Button size="sm" variant="secondary" onClick={() => void reject(p)}>
                          {t('Reject')}
                        </Button>
                      ) : null}
                    </div>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
      <SourcesCard sources={data.data?.sources ?? []} canManage={!!data.data?.can_manage_sources} reload={data.reload} />
    </CardRow>
  );
}

function AcceptForm({ p, project, allowed, onCancel, onDone }: { p: SkillProposal; project: SkillsProject; allowed: boolean; onCancel: () => void; onDone: (msg: string) => void }) {
  const [cap, setCap] = useState(project.capabilities[0]?.id ?? '');
  const [skill, setSkill] = useState(p.skill ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await workApi.acceptProposal(p.id, { org: project.org, project: project.project, capability: cap, skill: skill.trim() });
      onDone(t('{skill} from {source} added to {capability}. It waits for your approval, then "deir skills install --yes" puts it on disk.', { skill, source: p.name, capability: cap }));
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-3 rounded-btn border border-line bg-subtle p-3" onSubmit={(e) => void submit(e)} noValidate>
      {!allowed ? <FormMessage kind="error">{t('Read the repository first. Its source is not allowed yet: the workspace owner adds it under Allowed sources.')}</FormMessage> : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3">
        <Field label={t('Capability')}>
          {({ id }) => (
            <Select id={id} value={cap} onChange={(e) => setCap(e.target.value)}>
              {project.capabilities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('Skill folder')} hint={t('The folder with SKILL.md in that repository.')}>
          {({ id, describedBy }) => <Input id={id} aria-describedby={describedBy} value={skill} onChange={(e) => setSkill(e.target.value)} placeholder={t('e.g. {example}', { example: 'laravel-testing' })} dir="ltr" className="text-start" />}
        </Field>
      </div>
      {err ? <FormMessage kind="error">{err}</FormMessage> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={busy || !allowed || !cap || !skill.trim()}>
          {busy ? t('Adding…') : t('Add as pending')}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onCancel}>
          {t('Cancel')}
        </Button>
      </div>
    </form>
  );
}

function SourcesCard({ sources, canManage, reload }: { sources: { url: string; added_by: 'catalog' | 'human'; note?: string }[]; canManage: boolean; reload: () => void }) {
  const [url, setUrl] = useState('');
  const [left, setLeft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!GITHUB_REPO.test(url.trim())) {
      setLeft(true);
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await workApi.addSource(url.trim());
      setUrl('');
      setLeft(false);
      reload();
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  }

  // Only a GitHub repository: https://github.com/owner/repo (".git" or a trailing slash allowed).
  const typed = url.trim();
  const validUrl = GITHUB_REPO.test(typed);
  const urlError = typed && !validUrl && left ? t('Use a GitHub repository address: https://github.com/owner/repo') : null;

  async function remove(u: string) {
    setErr(null);
    try {
      await workApi.removeSource(u);
      reload();
    } catch (e2) {
      setErr(errorMessage(e2));
    }
  }

  return (
    <Card>
      <CardHeader title={t('Allowed sources')} note={tp(sources.length, "{n} repository skills may come from: the catalog's own and the ones you added.", "{n} repositories skills may come from: the catalog's own and the ones you added.")} />
      <ul role="region" tabIndex={0} data-scrollbox="" aria-label={t('Allowed sources, scrolls')} className="relative m-0 flex max-h-[420px] list-none flex-col overflow-y-auto overscroll-contain border-y border-line p-0">
        {sources.map((s) => (
          <li key={s.url} className="flex flex-wrap items-center gap-2 border-t border-line py-2 first:border-t-0">
            <a href={s.url} target="_blank" rel="noreferrer noopener" dir="ltr" className="min-w-0 font-mono text-xs no-underline [overflow-wrap:anywhere]">
              {s.url.replace(/^https:\/\/github\.com\//, '')}
            </a>
            <Badge className="ms-auto" tone={s.added_by === 'human' ? 'action' : 'neutral'}>
              {s.added_by === 'human' ? t('Added by you') : t('Catalog')}
            </Badge>
            {canManage && s.added_by === 'human' ? (
              <Button size="sm" variant="secondary" onClick={() => void remove(s.url)}>
                {t('Remove')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {canManage ? (
        <form onSubmit={(e) => void add(e)} noValidate>
          <Field
            label={t('Allow a source')}
            hint={t('Read the repository first: its skills will be able to run in your projects once approved.')}
            error={urlError}
            action={
              <Button type="submit" size="field" variant="primary" disabled={busy || !validUrl}>
                {t('Allow')}
              </Button>
            }
          >
            {({ id, describedBy, invalid }) => (
              <Input id={id} aria-describedby={describedBy} aria-invalid={invalid || undefined} value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => setLeft(true)} placeholder="https://github.com/owner/repo" dir="ltr" className="text-start" inputMode="url" autoComplete="off" spellCheck={false} />
            )}
          </Field>
        </form>
      ) : null}
      {err ? <FormMessage kind="error">{err}</FormMessage> : null}
    </Card>
  );
}
