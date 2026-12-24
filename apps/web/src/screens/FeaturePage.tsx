// One work item (a feature, fix, docs change or design): its kind, its acceptance criteria with the test and reviewer verdicts, its rounds, its brief and plan, and
// what it waits for. A draft is approved here with one button (the criteria and the plan together); its
// criteria can be changed in place until then. A stopped run can be given three more rounds. Until the build
// starts the kind can be changed, which starts the item again on the new kind's lane. Changing files
// works where the project's clone is; a server shows the item read-only and says where to do it.
import { CircleAlert, Pencil, Plus, Trash2, WifiOff } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { featuresApi, type CriterionFacts, type FeatureDetail } from '../components/features/api';
import { ChangeKind } from '../components/features/ChangeKind';
import { asKind, kindLabel, KindTag } from '../components/features/kinds';
import { AgentMark, CriteriaPips, LaptopName, Origin, StateBadge, stepLabel, stepOf, stepsOf, waitsFor } from '../components/features/parts';
import { PlanText } from '../components/features/PlanText';
import { PageHeader } from '../components/PageHeader';
import { PhoneNote } from '../components/PhoneNote';
import { Badge } from '../components/ui/badge';
import { Button, ButtonLink } from '../components/ui/button';
import { Card, CardHeader } from '../components/ui/card';
import { CopyLine } from '../components/ui/copy-line';
import { Dialog } from '../components/ui/dialog';
import { Field, FormMessage } from '../components/ui/input';
import { Segmented } from '../components/ui/segmented';
import { ApprovalActions } from '../components/work/ApprovalActions';
import { workApi } from '../components/work/api';
import { FeatureCost } from '../components/work/FeatureCost';
import { approvalKindLabel, clock, ColLabel, ErrorState, LoadingState, roleLabel, usd, useLiveReload } from '../components/work/ui';
import { useApi } from '../hooks/useApi';
import { errorMessage } from '../lib/api';
import { cn } from '../lib/cn';
import { relativeTime } from '../lib/format';
import { formatNumber, t } from '../lib/i18n';
import { paths } from '../lib/paths';
import { toast } from '../lib/toast';

type Mark = 'yes' | 'no' | 'none';

function MarkIcon({ m }: { m: Mark }) {
  if (m === 'yes') return <span className="font-semibold text-malachite" aria-label={t('yes')}>✓</span>;
  if (m === 'no') return <span className="font-semibold text-ochre" aria-label={t('failed')}>✕</span>;
  return <span className="text-faint" aria-label={t('not yet')}>—</span>;
}

const verdict = (v: 'PASS' | 'FAIL' | null): Mark => (v === 'PASS' ? 'yes' : v === 'FAIL' ? 'no' : 'none');

export default function FeaturePage() {
  const { org: orgParam, project = '', feature = '' } = useParams();
  const org = orgParam ?? null;
  const { phone } = useAuth();
  const item = useApi(() => featuresApi.get(org, project, feature), [org, project, feature]);
  const cost = useApi(() => workApi.featureCost(org, project, feature), [org, project, feature]);
  useLiveReload(item.reload, (e) => !e.feature || e.feature === feature);
  const [view, setView] = useState<'progress' | 'plan'>('progress');

  const crumbs = [{ label: t('Work'), to: paths.work() }, ...(org ? [{ label: item.data?.org_name ?? org, to: paths.orgWork(org) }] : []), { label: project, to: paths.work({ org, project }) }];
  if (item.error && !item.data)
    return (
      <>
        <PageHeader crumbs={crumbs} title={feature} />
        <ErrorState message={item.error} onRetry={item.reload} />
      </>
    );
  const f = item.data;
  if (!f)
    return (
      <>
        <PageHeader crumbs={crumbs} title={feature} />
        <LoadingState label={t('Loading the item')} />
      </>
    );

  const draft = f.can.approve || f.waiting.some((w) => w.kind === 'G1' || w.kind === 'G2');
  const design = f.approvals.find((a) => a.kind === 'GD' && a.status === 'pending');
  const offline = !!f.laptop && !f.laptop.online && f.state !== 'done';
  const done = f.state === 'done';
  const meta = (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
      <span className="inline-flex items-center gap-2">
        <KindTag kind={f.kind} pill />
        {f.can.change_kind && !phone ? <ChangeKind f={f} onDone={item.reload} /> : null}
      </span>
      <KindSetBy f={f} />
      <StateBadge f={f} />
      {f.laptop ? <LaptopName laptop={f.laptop} /> : null}
      <span>{relativeTime(f.updated_at)}</span>
      <Origin origin={f.origin} />
    </span>
  );

  return (
    <>
      <PageHeader
        crumbs={crumbs}
        title={f.title}
        description={meta}
        actions={
          <ButtonLink to={paths.feature(f.org, f.project, f.slug)} variant="secondary">
            {t('Open the flow')}
          </ButtonLink>
        }
      />
      {offline ? <OfflineBand name={f.laptop!.name} /> : null}
      {f.stopped && !done ? <Stopped f={f} phone={phone} onDone={item.reload} /> : null}
      {done ? (
        <Card className="flex-row items-center gap-3">
          <Badge tone="done">{t('Done')}</Badge>
          <span>{t('All criteria passed in round {n}.', { n: formatNumber(f.round) })}</span>
        </Card>
      ) : null}

      {draft ? (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-w-0 flex-col gap-5">
            <Criteria f={f} editing onChanged={item.reload} />
            <Plan f={f} />
          </div>
          <div className="order-first flex flex-col gap-5 lg:order-none lg:sticky lg:top-4">
            <ReadyToStart f={f} onDone={item.reload} />
          </div>
        </div>
      ) : (
        <>
          {design ? (
            <Card>
              <CardHeader title={t('The design waits for you')} action={<Badge tone="waiting">{approvalKindLabel(design)}</Badge>} />
              <p className="m-0 text-muted">{t('The screens wait for your answer. The rest of the work goes on.')}</p>
              <ApprovalActions approval={design} canDecide={design.canDecide} onDone={item.reload} />
            </Card>
          ) : null}
          <Segmented
            label={t('Show')}
            value={view}
            onChange={setView}
            options={[
              { value: 'progress', label: t('Progress') },
              { value: 'plan', label: t('Plan') },
            ]}
            className="self-start"
          />
          {view === 'plan' ? (
            <Plan f={f} />
          ) : (
            <>
              <Steps f={f} />
              <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
                <Criteria f={f} />
                <WorkingNow f={f} />
              </div>
              <Happened f={f} />
            </>
          )}
        </>
      )}
      {cost.data && !draft ? <FeatureCost cost={cost.data} save={(max) => workApi.setFeatureLimit(org, project, feature, max)} onSaved={cost.reload} /> : null}
    </>
  );
}

/** Who chose the item's kind: a person who changed it, or Horus from the request. Nothing when not known (a server). */
function KindSetBy({ f }: { f: FeatureDetail }) {
  if (f.kind_change.set_by_name) return <span>{t('Kind set by {name}', { name: f.kind_change.set_by_name })}</span>;
  if (f.synced) return null;
  return <span>{t('Kind chosen by {name}', { name: nameOf(f, 'chief-of-staff') })}</span>;
}

function OfflineBand({ name }: { name: string }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-card border border-line bg-band px-4 py-3">
      <WifiOff aria-hidden="true" className="mt-0.5 size-4 flex-none text-muted" />
      <span className="flex flex-col gap-0.5">
        <b className="font-semibold">{t('{laptop} is offline, so the work is paused.', { laptop: name })}</b>
        <span className="text-[13px] text-muted">{t('It goes on from the same place when the laptop is back.')}</span>
      </span>
    </div>
  );
}

/** Where the work is changed when this page cannot: the laptop's own office, or its terminal. */
function OnTheLaptop({ children }: { children: ReactNode }) {
  return <p className="m-0 rounded-btn bg-lapis-bg px-3 py-2.5 text-[13px] text-lapis-ink">{children}</p>;
}

function Stopped({ f, phone, onDone }: { f: FeatureDetail; phone: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const failing = f.criteria.failing;
  async function resume() {
    setBusy(true);
    try {
      await featuresApi.resume(f.org, f.project, f.slug);
      toast({ kind: 'success', text: t('Three more rounds: the work goes on.') });
      onDone();
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="flex-row items-start gap-3">
      <CircleAlert aria-hidden="true" className="mt-1 size-5 flex-none text-ochre" />
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="m-0 font-display text-xl leading-[26px]">{t('Stopped after {n} failed rounds', { n: formatNumber(f.failed_rounds) })}</h2>
          <span className="text-muted">
            {failing.length ? t('{id} failed each time. Nothing more is spent until you decide.', { id: failing.join(t(', ')) }) : t('Nothing more is spent until you decide.')}
          </span>
        </div>
        {f.can.resume && !phone ? (
          <div className="flex flex-wrap gap-2.5">
            <Button variant="primary" disabled={busy} onClick={resume}>
              {busy ? t('Starting…') : t('Try 3 more rounds')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <OnTheLaptop>{t('Give it more rounds on the laptop that runs it: in its office, or in a terminal in the project:')}</OnTheLaptop>
            <CopyLine text={`deir run resume ${f.slug}`} />
          </div>
        )}
      </div>
    </Card>
  );
}

function ReadyToStart({ f, onDone }: { f: FeatureDetail; onDone: () => void }) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const gates = f.waiting.filter((w) => w.kind === 'G1' || w.kind === 'G2');
  async function decide(decision: 'approve' | 'reject', n?: string) {
    setBusy(decision);
    setError(null);
    try {
      await featuresApi.decide(f.org, f.project, f.slug, decision, n);
      setAsking(false);
      setNote('');
      toast({ kind: 'success', text: decision === 'approve' ? t('Approved: {title}', { title: f.title }) : t('Sent back: {title}', { title: f.title }) });
      onDone();
    } catch (e) {
      if (asking) setError(errorMessage(e));
      else toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }
  return (
    <Card>
      <CardHeader
        title={t('Ready to start?')}
        action={
          <span className="flex flex-wrap gap-1.5">
            {gates.map((g) => (
              <Badge key={g.id} tone="waiting">
                {approvalKindLabel(g)}
              </Badge>
            ))}
          </span>
        }
      />
      <p className="m-0 text-muted">
        {f.laptop
          ? t('Once you approve, the work runs on {laptop} until every criterion passes. It stops and asks you if three rounds fail.', { laptop: f.laptop.name })
          : t('Once you approve, the work runs until every criterion passes. It stops and asks you if three rounds fail.')}
      </p>
      {f.can.approve ? (
        <div className="flex flex-wrap gap-2.5">
          <Button variant="primary" disabled={busy !== null} onClick={() => decide('approve')}>
            {busy === 'approve' ? t('Approving…') : t('Approve and start')}
          </Button>
          <Button disabled={busy !== null} onClick={() => setAsking(true)}>
            {t('Ask for a change')}
          </Button>
        </div>
      ) : (
        <span className="text-[13px] text-muted">{t('Your role does not decide this kind of approval.')}</span>
      )}
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title={t('Ask for a change')}
        footer={
          <>
            <Button onClick={() => setAsking(false)} disabled={busy !== null}>
              {t('Cancel')}
            </Button>
            <Button variant="danger" onClick={() => decide('reject', note.trim() || undefined)} disabled={busy !== null}>
              {busy === 'reject' ? t('Sending…') : t('Send back')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t('What should change (optional)')} hint={t('Recorded with the decision; Horus passes it on in chat.')}>
            {({ id, describedBy }) => (
              <textarea
                id={id}
                aria-describedby={describedBy}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                maxLength={2000}
                className="w-full rounded-btn border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              />
            )}
          </Field>
          {error ? <FormMessage kind="error">{error}</FormMessage> : null}
        </div>
      </Dialog>
    </Card>
  );
}

/** The last reason a reviewer gave for sending a criterion back, with who. */
function lastReason(f: FeatureDetail, id: string): { by: string; reason: string } | null {
  for (const r of [...f.facts.rounds].reverse()) {
    const x = r.fails.find((y) => y.ac === id && y.reason);
    if (x) return { by: x.by, reason: x.reason! };
  }
  return null;
}

/** The agent's name for a role, from the item's team; the role itself otherwise. */
function nameOf(f: FeatureDetail, role: string): string {
  return f.team.find((m) => m.role === role)?.name ?? roleLabel(role);
}

function NotShared() {
  return <OnTheLaptop>{t('This project keeps the text of its criteria and plan on the laptop. Its owner can share it with the server in the project’s settings, on the laptop.')}</OnTheLaptop>;
}

function Criteria({ f, editing, onChanged }: { f: FeatureDetail; editing?: boolean; onChanged?: () => void }) {
  const { phone } = useAuth();
  const [open, setOpen] = useState<string | null>(null);
  const editable = !!editing && f.can.edit_criteria && !phone;
  const passedNote = f.criteria.total
    ? `${t('{n} of {total} passed', { n: formatNumber(f.criteria.passed), total: formatNumber(f.criteria.total) })}${f.round > 1 || f.facts.rounds.length ? ` · ${t('round {n}', { n: formatNumber(f.round) })}` : ''}`
    : undefined;
  return (
    <Card>
      <CardHeader title={t('Acceptance criteria')} note={editing ? (f.lane === 'fix' ? t('The fix is done when all of these pass.') : t('The feature is done when all of these pass.')) : passedNote} />
      {!f.text_shared ? <NotShared /> : null}
      {editing && !editable && f.synced ? <OnTheLaptop>{t('To change a criterion, open this feature in the office of the laptop that runs it.')}</OnTheLaptop> : null}
      {!f.facts.criteria.length ? <span className="text-muted">{t('Not written yet')}</span> : null}
      {f.facts.criteria.length ? (
        <div className="flex flex-col">
          {!editing ? (
            <div className="hidden grid-cols-[minmax(0,1fr)_repeat(4,88px)] gap-2 pb-2 sm:grid">
              <span />
              {[t('Test written'), t('Passes'), t('Code review'), t('QA')].map((h) => (
                <span key={h} className="text-center text-xs font-semibold text-muted">
                  {h}
                </span>
              ))}
            </div>
          ) : null}
          <ul className="m-0 list-none p-0">
            {f.facts.criteria.map((c) =>
              open === c.id ? (
                <CriterionForm key={c.id} f={f} c={c} onClose={() => setOpen(null)} onChanged={onChanged} />
              ) : (
                <CriterionRow key={c.id} f={f} c={c} editing={editing} onEdit={editable ? () => setOpen(c.id) : undefined} />
              ),
            )}
            {editable && open === '+' ? <CriterionForm f={f} onClose={() => setOpen(null)} onChanged={onChanged} /> : null}
          </ul>
        </div>
      ) : null}
      {editable && open !== '+' ? (
        <button type="button" onClick={() => setOpen('+')} className="inline-flex cursor-pointer items-center gap-2 self-start border-0 bg-transparent p-0 font-semibold text-lapis">
          <Plus aria-hidden="true" className="size-4" />
          {t('Add a criterion')}
        </button>
      ) : null}
    </Card>
  );
}

function CriterionRow({ f, c, editing, onEdit }: { f: FeatureDetail; c: CriterionFacts; editing?: boolean; onEdit?: () => void }) {
  const why = editing ? null : lastReason(f, c.id);
  const sentBack = c.test === 'fail' || c.review === 'FAIL' || c.qa === 'FAIL';
  const text = (
    <span className="flex min-w-0 flex-col gap-1">
      <span>{c.text !== null ? <bdi>{c.text}</bdi> : <span className="text-muted">{t('Criterion {id}', { id: c.id })}</span>}</span>
      {why && sentBack ? (
        <span className="text-[13px] text-ochre">
          {nameOf(f, why.by)}: <bdi>{why.reason}</bdi>
        </span>
      ) : null}
    </span>
  );
  return (
    <li className={cn('grid gap-x-2 gap-y-2 border-t border-line py-3', editing ? 'grid-cols-[52px_minmax(0,1fr)_auto]' : 'grid-cols-[52px_minmax(0,1fr)] sm:grid-cols-[52px_minmax(0,1fr)_repeat(4,88px)]')}>
      <code className="pt-0.5 text-[12.5px] text-muted">{c.id}</code>
      {text}
      {editing ? (
        onEdit ? (
          <Button size="sm" variant="ghost" onClick={onEdit} aria-label={t('Edit {id}', { id: c.id })}>
            <Pencil aria-hidden="true" className="size-4" />
          </Button>
        ) : (
          <span />
        )
      ) : (
        <span className="col-start-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[13px] sm:contents">
          {(
            [
              [t('Test written'), c.red ? 'yes' : 'none'],
              [t('Passes'), c.test === 'pass' ? 'yes' : c.test === 'fail' ? 'no' : 'none'],
              [t('Code review'), verdict(c.review)],
              [t('QA'), verdict(c.qa)],
            ] as [string, Mark][]
          ).map(([label, m]) => (
            <span key={label} className="flex items-center gap-1.5 whitespace-nowrap sm:justify-center">
              <span className="text-muted sm:hidden">{label}</span>
              <MarkIcon m={m} />
            </span>
          ))}
        </span>
      )}
    </li>
  );
}

function CriterionForm({ f, c, onClose, onChanged }: { f: FeatureDetail; c?: CriterionFacts; onClose: () => void; onChanged?: () => void }) {
  const [text, setText] = useState(c?.text ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(value: string | null) {
    setBusy(true);
    setError(null);
    try {
      await featuresApi.changeCriterion(f.org, f.project, f.slug, { ...(c ? { id: c.id } : {}), text: value });
      onClose();
      onChanged?.();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="flex flex-col gap-2.5 border-t border-line py-3">
      <form
        className="flex flex-col gap-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void save(text.trim());
        }}
      >
        <label className="flex flex-col gap-1.5">
          <ColLabel>{c ? t('Criterion {id}', { id: c.id }) : t('Add a criterion')}</ColLabel>
          <textarea
            autoFocus
            dir="auto"
            rows={2}
            value={text}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            className="w-full rounded-btn border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
          />
        </label>
        <span className="text-[13px] text-muted">{t('Saved to the spec on this laptop.')}</span>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" size="sm" disabled={busy || !text.trim()}>
            {busy ? t('Saving…') : t('Save')}
          </Button>
          <Button type="button" size="sm" disabled={busy} onClick={onClose}>
            {t('Cancel')}
          </Button>
          {c ? (
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)} className="ms-auto text-ochre">
              <Trash2 aria-hidden="true" className="size-4" />
              {t('Remove {id}', { id: c.id })}
            </Button>
          ) : null}
        </div>
        {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      </form>
    </li>
  );
}

function Plan({ f }: { f: FeatureDetail }) {
  return (
    <Card>
      <CardHeader title={t('Plan')} />
      {!f.text_shared ? <NotShared /> : null}
      {f.facts.brief ? (
        <section className="flex flex-col gap-1.5">
          <ColLabel>{t('You asked')}</ColLabel>
          <PlanText text={f.facts.brief} />
        </section>
      ) : null}
      {f.facts.plan ? (
        <section className="flex flex-col gap-1.5">
          <ColLabel>{t('How it will be built')}</ColLabel>
          <PlanText text={f.facts.plan} />
        </section>
      ) : f.text_shared ? (
        <span className="text-muted">{t('No plan written yet.')}</span>
      ) : null}
      {f.team.length ? (
        <section className="flex flex-col gap-2.5">
          <ColLabel>{t('Who works on it')}</ColLabel>
          <ul className="m-0 flex list-none flex-wrap gap-x-6 gap-y-2.5 p-0">
            {f.team.map((m) => (
              <li key={m.role} className="flex items-center gap-2">
                <AgentMark role={m.role} />
                <span>
                  <b className="font-semibold">{m.name}</b> <span className="text-muted">{roleLabel(m.role)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Card>
  );
}

function Steps({ f }: { f: FeatureDetail }) {
  const now = stepOf(f);
  const steps = stepsOf(f);
  const at = steps.indexOf(now);
  return (
    <ol aria-label={t('Progress')} className={cn('m-0 grid list-none grid-cols-3 gap-x-3 gap-y-3 p-0', steps.length === 6 ? 'sm:grid-cols-6' : 'sm:grid-cols-5')}>
      {steps.map((s, i) => {
        const done = f.state === 'done' || i < at;
        const current = i === at && f.state !== 'done';
        return (
          <li key={s} aria-current={current ? 'step' : undefined} className="flex flex-col gap-2">
            <span className={cn('h-1 rounded-full', done ? 'bg-malachite' : current ? (f.stopped ? 'bg-ochre' : 'bg-faience') : 'bg-line-strong')} />
            <span className={cn('text-[13px]', current ? 'font-semibold text-ink' : 'text-muted')}>{stepLabel(s, f)}</span>
          </li>
        );
      })}
    </ol>
  );
}

function WorkingNow({ f }: { f: FeatureDetail }) {
  const plan = f.approvals.filter((a) => (a.kind === 'G2' || a.kind === 'G1') && a.status === 'approved' && !a.earlier).pop();
  const offline = !!f.laptop && !f.laptop.online;
  const who = offline ? [] : f.working;
  return (
    <Card>
      <CardHeader title={t('Working now')} />
      {who.length ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {who.map((w) => (
            <li key={`${w.role}-${w.since}`} className="flex items-center gap-3">
              <AgentMark role={w.role} size={36} />
              <span className="flex flex-col">
                <span>
                  <b className="font-semibold">{w.name}</b> <span className="text-muted">{roleLabel(w.role)}</span>
                </span>
                <span className="text-[13px] text-muted">{relativeTime(w.since)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-muted">{t('Nobody')}</span>
      )}
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5 border-t border-line pt-4 text-[13px]">
        {f.state !== 'done' ? (
          <>
            <dt className="text-muted">{t('Waits for')}</dt>
            <dd className="m-0">{waitsFor(f)}</dd>
          </>
        ) : null}
        {f.laptop ? (
          <>
            <dt className="text-muted">{t('Runs on')}</dt>
            <dd className="m-0">
              <LaptopName laptop={f.laptop} since />
            </dd>
          </>
        ) : null}
        <dt className="text-muted">{t('Cost so far')}</dt>
        <dd className="m-0">{usd(f.spent_usd)}</dd>
        <dt className="text-muted">{t('Criteria')}</dt>
        <dd className="m-0">
          <CriteriaPips c={f.criteria} wide />
        </dd>
        {plan ? (
          <>
            <dt className="text-muted">{t('Plan')}</dt>
            <dd className="m-0">{plan.decided_by_name ? t('Approved by {name}', { name: plan.decided_by_name }) : t('Approved')}</dd>
          </>
        ) : null}
      </dl>
    </Card>
  );
}

/** The rounds, newest first, with each criterion a reviewer sent back and why; then the approvals before the build. */
function Happened({ f }: { f: FeatureDetail }) {
  const rounds = [...f.facts.rounds].reverse();
  const decided = f.approvals.filter((a) => a.status !== 'pending' && a.decided_at).sort((a, b) => (b.decided_at ?? '').localeCompare(a.decided_at ?? ''));
  const restart = f.kind_change.restarted_at;
  if (!rounds.length && !decided.length && !restart) return null;
  return (
    <Card>
      <CardHeader title={t('What happened')} />
      <div className="flex flex-col gap-4">
        {rounds.map((r) => (
          <section key={r.round} className="flex flex-col">
            <h3 className="m-0 flex items-center gap-2 border-b border-line pb-2 text-xs font-semibold uppercase tracking-[0.05em] text-muted">
              {t('Round {n}', { n: formatNumber(r.round) })}
              <span className={cn('normal-case tracking-normal', r.result === 'PASS' ? 'text-malachite' : 'text-ochre')}>{r.result === 'PASS' ? t('passed') : t('sent back')}</span>
            </h3>
            {r.fails.length ? (
              r.fails.map((x, i) => (
                <Line key={i} at={r.at}>
                  <b className="font-semibold">{nameOf(f, x.by)}</b> {t('sent {id} back', { id: x.ac })}
                  {x.reason ? (
                    <>
                      {': '}
                      <bdi>{x.reason}</bdi>
                    </>
                  ) : null}
                </Line>
              ))
            ) : (
              <Line at={r.at}>{t('Every criterion passed the review.')}</Line>
            )}
          </section>
        ))}
        {decided.length || restart ? (
          <section className="flex flex-col">
            <h3 className="m-0 border-b border-line pb-2 text-xs font-semibold uppercase tracking-[0.05em] text-muted">{t('Before the build')}</h3>
            {restart ? (
              <Line at={restart}>
                {f.kind_change.set_by_name ? <b className="font-semibold">{f.kind_change.set_by_name}</b> : null}{' '}
                {t('changed the kind to {kind}; the item started again', { kind: kindLabel(asKind(f.kind)) })}
              </Line>
            ) : null}
            {decided.map((a) =>
              a.status === 'withdrawn' ? (
                <Line key={a.id} at={a.decided_at!}>
                  <Badge className="me-2">{t('Withdrawn|approval')}</Badge>
                  <span className="text-muted">{t('{what}, when the kind changed', { what: approvalKindLabel(a) })}</span>
                </Line>
              ) : (
                <Line key={a.id} at={a.decided_at!}>
                  {a.decided_by_name ? <b className="font-semibold">{a.decided_by_name}</b> : null} {a.status === 'approved' ? t('approved {what}', { what: approvalKindLabel(a) }) : t('sent back {what}', { what: approvalKindLabel(a) })}
                  {a.note ? <span className="text-muted">: “{a.note}”</span> : null}
                </Line>
              ),
            )}
          </section>
        ) : null}
      </div>
      <PhoneNote>{t('Change criteria and the kind, and give more rounds, from the computer.')}</PhoneNote>
    </Card>
  );
}

function Line({ at, children }: { at: string; children: ReactNode }) {
  return (
    <div className="flex gap-4 border-b border-line py-2.5 last:border-b-0">
      <span className="w-[72px] flex-none text-[12.5px] text-muted">{clock(at)}</span>
      <span className="min-w-0">{children}</span>
    </div>
  );
}
