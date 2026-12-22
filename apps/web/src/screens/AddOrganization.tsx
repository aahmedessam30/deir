// Add organization (mockup: AddOrganization.dc.html). An organization is one company you run, with its
// own agents, projects, budget and members; organizations sit side by side. Its budget starts Unlimited
// unless you set a limit here. Only the workspace owner creates organizations (the office checks too).
import { Building2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useUser } from '../auth/AuthProvider';
import { WORKSPACE_CHANGED_EVENT } from '../components/AppShell';
import { workApi, type TemplateSummary } from '../components/work/api';
import { BudgetFields, policyOf, type BudgetDraft } from '../components/work/BudgetEditor';
import { ErrorState, LoadingState } from '../components/work/ui';
import { PageHeader } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button, ButtonLink } from '../components/ui/button';
import { Card, CardHeader } from '../components/ui/card';
import { Field, FormMessage, Input } from '../components/ui/input';
import { useApi } from '../hooks/useApi';
import { ApiError, errorMessage } from '../lib/api';
import { cn } from '../lib/cn';
import { t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import { roleLabel, slugify } from '../lib/labels';
import { Segmented } from '../components/ui/segmented';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;

export default function AddOrganization() {
  const user = useUser();
  const navigate = useNavigate();
  const templates = useApi(() => workApi.templates(), []);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [ownerKind, setOwnerKind] = useState<'user' | 'org'>('user');
  const [owner, setOwner] = useState('');
  const [budget, setBudget] = useState<BudgetDraft>({ mode: 'unlimited', monthly: '', daily: '' });
  const [template, setTemplate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; slug?: string; owner?: string }>({});

  const id = slugEdited ? slug : slugify(name);
  const list = templates.data?.templates ?? [];
  const chosen: TemplateSummary | undefined = list.find((tpl) => tpl.id === (template ?? templates.data?.default)) ?? list[0];

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: typeof fieldErrors = {};
    if (!name.trim()) errs.name = t('Give the organization a name.');
    if (!SLUG_RE.test(id)) errs.slug = t('Lowercase letters, digits and dashes, starting with a letter or digit.');
    if (owner.trim() && !OWNER_RE.test(owner.trim())) errs.owner = t('A user or organization name: letters, digits, dots, dashes and underscores.');
    const { policy, error: budgetError } = policyOf(budget);
    setFieldErrors(errs);
    if (Object.keys(errs).length || !policy) {
      setError(budgetError ?? null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await workApi.createOrg({
        id,
        name: name.trim(),
        ...(chosen ? { template: chosen.id } : {}),
        ...(owner.trim() ? { git_owner: owner.trim(), git_owner_kind: ownerKind } : {}),
        ...(policy.mode === 'limited' ? { budget: policy } : {}),
      });
      window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
      navigate(paths.org(created.id));
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setFieldErrors({ slug: err.message });
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader crumbs={[{ label: t('Organizations'), to: paths.home() }, { label: t('Add organization') }]} title={t('Add organization')} />
      <div className="flex items-start gap-3 rounded-card border border-line bg-subtle px-4 py-3 text-[13px] text-ink-2">
        <Building2 size={18} aria-hidden="true" className="mt-px flex-none text-gold-ink" />
        <p className="m-0">{t('An organization is one company you run. It has its own agents, projects, budget and members. Organizations sit side by side in the same Deir, not one inside the other.')}</p>
      </div>
      {!user.workspaceOwner ? (
        <Card>
          <CardHeader title={t('Only the workspace owner adds organizations')} />
          <p className="m-0 text-[13px] text-muted">{t('Ask the person who runs this Deir to add it, or to give you a role in an existing one.')}</p>
          <div>
            <ButtonLink to={paths.home()}>{t('Back to home')}</ButtonLink>
          </div>
        </Card>
      ) : (
        <form onSubmit={submit} noValidate className="grid grid-cols-[repeat(auto-fit,minmax(min(420px,100%),1fr))] items-start gap-5">
          <div className="flex min-w-0 flex-col gap-5">
            <Card>
              <CardHeader title={t('Organization details')} />
              <Field label={t('Name')} hint={t('Shown in the sidebar and on every approval.')} error={fieldErrors.name}>
                {({ id: fid, describedBy, invalid }) => <Input id={fid} aria-describedby={describedBy} aria-invalid={invalid || undefined} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} disabled={busy} autoFocus />}
              </Field>
              <Field label={t('Slug')} hint={t('Used in folders and links. Lowercase letters, digits and dashes.')} error={fieldErrors.slug}>
                {({ id: fid, describedBy, invalid }) => (
                  <div className="flex items-stretch" dir="ltr">
                    <span className="inline-flex items-center rounded-s-btn border border-e-0 border-line-strong bg-subtle px-3 font-mono text-[13px] text-muted">deir/</span>
                    <Input
                      id={fid}
                      aria-describedby={describedBy}
                      aria-invalid={invalid || undefined}
                      value={id}
                      maxLength={63}
                      onChange={(e) => {
                        setSlugEdited(true);
                        setSlug(e.target.value.toLowerCase());
                      }}
                      disabled={busy}
                      className="rounded-s-none font-mono"
                    />
                  </div>
                )}
              </Field>
            </Card>
            <Card>
              <CardHeader title={t('Git owner')} note={t('Optional and informational: Deir never calls the git host.')} />
              <Segmented
                label={t('Git owner kind')}
                value={ownerKind}
                onChange={setOwnerKind}
                disabled={busy}
                options={[
                  { value: 'user', label: t('GitHub user') },
                  { value: 'org', label: t('GitHub organization') },
                ]}
              />
              <Field
                label={ownerKind === 'user' ? t('User name') : t('Organization name')}
                hint={owner.trim() ? t('New repos go to github.com/{owner}. You can change this later; Deir moves the links, not the code.', { owner: owner.trim() }) : t('Repos under your own account or a shared organization.')}
                error={fieldErrors.owner}
              >
                {({ id: fid, describedBy, invalid }) => <Input id={fid} aria-describedby={describedBy} aria-invalid={invalid || undefined} value={owner} onChange={(e) => setOwner(e.target.value)} disabled={busy} />}
              </Field>
            </Card>
            <Card>
              <CardHeader title={t('Organization budget')} />
              <BudgetFields draft={budget} onChange={setBudget} disabled={busy} />
              <p className="m-0 text-xs text-muted">{t('This covers the organization as a whole. Each project picks its own budget, also Unlimited unless you set one.')}</p>
            </Card>
            {error ? <FormMessage kind="error">{error}</FormMessage> : null}
            <div className="flex flex-wrap gap-2.5">
              <Button type="submit" variant="primary" size="lg" disabled={busy || !templates.data}>
                {busy ? t('Creating…') : t('Create organization')}
              </Button>
              <ButtonLink to={paths.home()} size="lg">
                {t('Cancel')}
              </ButtonLink>
            </div>
          </div>
          <Card>
            <CardHeader title={t('Staff template')} note={t('Who gets hired when you create the organization.')} />
            {templates.error && !templates.data ? <ErrorState message={templates.error} onRetry={templates.reload} /> : null}
            {templates.loading && !templates.data ? <LoadingState label={t('Loading templates')} /> : null}
            {list.length > 1 ? (
              <div role="radiogroup" aria-label={t('Staff template')} className="flex flex-wrap gap-2">
                {list.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    role="radio"
                    aria-checked={chosen?.id === tpl.id}
                    onClick={() => setTemplate(tpl.id)}
                    className={cn('min-h-9 cursor-pointer rounded-full border px-3.5 text-[13px] font-semibold', chosen?.id === tpl.id ? 'border-ink bg-ink text-bg' : 'border-line-strong bg-surface text-ink-2')}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            ) : null}
            {chosen ? (
              <>
                <div className="flex items-baseline gap-2">
                  <span className="font-display text-lg">{chosen.label}</span>
                  <span className="text-[13px] text-muted">
                    {tp(chosen.agents, '{n} agent', '{n} agents')} · {t('{n} on', { n: chosen.enabledAgents })}
                  </span>
                </div>
                <ul className="m-0 flex list-none flex-col p-0">
                  {chosen.departments.map((d) => {
                    const on = d.agents.filter((a) => a.enabled);
                    return (
                      <li key={d.id} className="grid grid-cols-[120px_minmax(0,1fr)] gap-3 border-t border-line py-2.5">
                        <span className="flex flex-col">
                          <span className="font-semibold">{d.name}</span>
                          <span className="text-xs text-muted">{on.length ? `${d.agents.length}` : t('off by default')}</span>
                        </span>
                        <span className="text-[13px] text-ink-2">
                          {d.agents.map((a, i) => (
                            <span key={a.role} className={a.enabled ? undefined : 'text-muted'}>
                              {i ? ', ' : ''}
                              {a.name}
                              {d.agents.length === 1 ? `${t(', ')}${roleLabel(a.role)}` : ''}
                              {a.perRelease ? ` (${t('per release')})` : ''}
                            </span>
                          ))}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <p className="m-0 text-xs text-muted">
                  {t("You can rename agents or switch them on or off later in the organization's roster.yaml.")} {list.length === 1 ? <Badge className="ms-1">{t('More templates come later')}</Badge> : null}
                </p>
              </>
            ) : null}
          </Card>
        </form>
      )}
    </>
  );
}
