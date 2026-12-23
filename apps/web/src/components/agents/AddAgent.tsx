// "Add an agent": a window with four ways in (answer simple questions, copy an agent, upload a file, paste its
// text). Every way ends on the same summary, in plain words, before anything is saved; the file itself is there to
// open and edit. Step by step writes the instructions with the chosen AI tool, or from a ready template. What the
// agent may do always comes from the person's own ticks. Editing a custom agent opens on its summary.
import { ChartColumn, ClipboardPaste, Code, Copy, Ellipsis, FileText, LoaderCircle, MessageSquareText, PenLine, Search, ShieldCheck, Upload, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { departmentName } from '../../lib/department-name';
import { currentLocale, formatNumber, t } from '../../lib/i18n';
import { toast } from '../../lib/toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { ConfirmDialog, Dialog } from '../ui/dialog';
import { Field, FormMessage, Input } from '../ui/input';
import { Picker, type PickerOption } from '../ui/picker';
import { agentFileFromDraft, allowed, answersKey, departmentOf, KINDS, readable, renameAgentFile, roleFromName, templateInstructions, withDepartment, withInstructions, withModel, type Draft, type Kind } from './agent-file-text';
import { DepartmentForm } from './Department';
import { agentsApi, type AgentFileProblem, type AiTool, type CheckedAgent, type CustomAgentsData } from './custom-agents-api';

/** What the window opens with: nothing (for one department, or any), or a custom agent's file to change. */
export interface AgentStart {
  text: string;
  replace: boolean;
  department?: string;
}

type View = 'start' | 'guided' | 'copy' | 'upload' | 'paste' | 'writing' | 'failed' | 'review';
type Way = Extract<View, 'guided' | 'copy' | 'upload' | 'paste'>;

const NEW = '+new'; // the last choice of the department list (not an id: those have no plus sign)
const MAX_BYTES = 32 * 1024;
const area = 'w-full rounded-btn border border-line-strong bg-surface px-3 py-2 text-sm text-ink';
const card = 'flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-3 text-start text-sm transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-lapis';
const cardTone = (on: boolean) => (on ? 'border-lapis bg-lapis-bg' : 'border-line-strong bg-surface hover:bg-band');

const ways = (): { way: Way; icon: LucideIcon; title: string; note: string }[] => [
  { way: 'guided', icon: MessageSquareText, title: t('Step by step'), note: t('Answer a few simple questions and Deir writes the agent for you.') },
  { way: 'copy', icon: Copy, title: t('Copy an agent'), note: t('Start from one you already have and change it.') },
  { way: 'upload', icon: Upload, title: t('Upload a file'), note: t('You have an agent file on this computer.') },
  { way: 'paste', icon: ClipboardPaste, title: t('Paste the text'), note: t('Someone sent you an agent in a message.') },
];

const kinds = (): [Kind, LucideIcon, string][] => [
  ['writes', PenLine, t('Writes')],
  ['researches', Search, t('Researches')],
  ['reviews', ShieldCheck, t('Reviews work')],
  ['numbers', ChartColumn, t('Works with numbers')],
  ['builds', Code, t('Builds software')],
  ['other', Ellipsis, t('Something else')],
];

/** Why an AI tool wrote nothing, and what helps. */
function writeProblem(e: unknown, tool: AiTool): { title: string; help: string } {
  const code = e instanceof ApiError ? e.code : '';
  if (code === 'write_signed_out') return { title: t('{tool} is signed out on this computer', { tool: tool.name }), help: t('Open a terminal, run “{command}” and sign in. Then try again.', { command: tool.command }) };
  if (code === 'write_not_installed') return { title: t('{tool} is not installed on this computer', { tool: tool.name }), help: t('Install it, or go on without AI.') };
  if (code === 'write_timeout') return { title: t('{tool} took too long to answer', { tool: tool.name }), help: t('Try again, or go on without AI.') };
  return { title: t('{tool} did not write the instructions', { tool: tool.name }), help: errorMessage(e) };
}

export function AddAgentDialog({ org, orgName, data, start, onDepartment, onClose, onSaved }: { org: string; orgName: string; data: CustomAgentsData; start: AgentStart; onDepartment: () => void; onClose: () => void; onSaved: () => void }) {
  const { ai } = data;
  const [draft, setDraft] = useState<Draft>(() => {
    const tool = ai.tools.find((x) => x.id === ai.default?.tool) ?? ai.tools.find((x) => x.works)!;
    const model = ai.default?.model ?? (tool.models.find((m) => m.suggested) ?? tool.models[0]!).id;
    return { job: '', kind: '', name: '', department: start.department ?? '', reads: '', gives: '', never: '', may: KINDS.other.may, tool: tool.id, model };
  });
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const tool = ai.tools.find((x) => x.id === draft.tool)!;
  const canWrite = ai.can_write && tool.installed;
  const [withAi, setWithAi] = useState(true);
  const [remember, setRemember] = useState(false);

  const [view, setView] = useState<View>(start.replace ? 'review' : 'start');
  const [way, setWay] = useState<Way>(start.replace ? 'paste' : 'guided');
  const [step, setStep] = useState(0);
  /** A step opened from the summary: it goes straight back there. */
  const [changing, setChanging] = useState(false);

  const [text, setText] = useState(start.text);
  const [agent, setAgent] = useState<CheckedAgent | null>(null);
  /** Who wrote the instructions, and the answers they were written from. */
  const [written, setWritten] = useState<{ by: 'ai' | 'template'; from: string } | null>(null);
  const [fileName, setFileName] = useState('');
  const [problems, setProblems] = useState<AgentFileProblem[]>([]);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState<{ title: string; help: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const writing = useRef<AbortController | null>(null);
  useEffect(() => () => writing.current?.abort(), []);
  // A new screen takes the focus, so the keyboard and a screen reader start at its top and not on a button that is gone.
  const content = useRef<HTMLDivElement>(null);
  const shown = useRef(`${view} ${step}`);
  useEffect(() => {
    if (shown.current === `${view} ${step}`) return;
    shown.current = `${view} ${step}`;
    content.current?.focus();
  }, [view, step]);

  const guided = way === 'guided';
  const departments = data.departments.filter((d) => d.id !== 'leadership'); // Horus leads alone
  const named = departmentOf(text);
  // Guided: the answer. A file: the department chosen here, else the one the file names (when the organization has it).
  const department = guided ? draft.department : departments.some((d) => d.id === named) ? named : draft.department;

  /** Checks a file; when it is right, shows its summary. */
  async function review(next: string) {
    setBusy(true);
    setProblems([]);
    setMessage('');
    setText(next);
    try {
      const r = await agentsApi.save(org, next, { replace: start.replace, check: true });
      setAgent(r.agent);
      setView('review');
      return true;
    } catch (e) {
      show(e);
      return false;
    } finally {
      setBusy(false);
    }
  }
  function show(e: unknown) {
    const list = e instanceof ApiError && Array.isArray(e.details.problems) ? (e.details.problems as AgentFileProblem[]) : [];
    setProblems(list);
    setMessage(list.length ? '' : errorMessage(e));
  }
  // An agent to edit opens on its summary; one that needs something first (a department) opens on its text.
  useEffect(() => {
    if (start.replace) void review(start.text).then((ok) => (ok ? undefined : setView('paste')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fileOf = (body: string) => agentFileFromDraft(draft, body, data.capabilities);
  async function finish(by: 'ai' | 'template', body: string) {
    setWritten({ by, from: answersKey(draft) });
    if (!(await review(fileOf(body)))) setView('review');
  }
  async function write() {
    if (!withAi || !canWrite) return finish('template', templateInstructions(draft));
    const stop = new AbortController();
    writing.current = stop;
    setView('writing');
    try {
      const { job, reads, gives, never, name, may } = draft;
      const r = await agentsApi.write(org, { answers: { name, job, reads, gives, never, may }, tool: draft.tool, model: draft.model }, stop.signal);
      if (!stop.signal.aborted) await finish('ai', r.text);
    } catch (e) {
      if (stop.signal.aborted) return;
      setFailure(writeProblem(e, tool));
      setView('failed');
    }
  }
  const useTemplate = () => {
    writing.current?.abort();
    void finish('template', templateInstructions(draft));
  };

  async function save() {
    setBusy(true);
    setProblems([]);
    setMessage('');
    try {
      await agentsApi.save(org, text, { replace: start.replace, ...(guided && remember && agent?.tier === draft.model ? { remember: { tool: draft.tool, model: draft.model } } : {}) });
      toast({ kind: 'success', text: start.replace ? t('The agent is saved.') : t('The agent is in the organization. Add it to a project from that project’s page.') });
      onSaved();
    } catch (e) {
      show(e);
    } finally {
      setBusy(false);
    }
  }

  const go = (next: Way) => {
    if (next !== way) {
      setText('');
      setFileName('');
      setWritten(null);
    }
    setAgent(null);
    setProblems([]);
    setMessage('');
    setStep(0);
    setChanging(false);
    setWay(next);
    setView(next);
  };
  const touched = start.replace ? text !== start.text : !!(draft.job || draft.name || text);
  const leave = () => (touched ? setLeaving(true) : onClose());

  const pickDepartment = (id: string) => {
    set({ department: id });
    if (!guided) setText(withDepartment(text, id));
    if (view === 'review') void review(withDepartment(text, id));
  };
  const departmentField = (
    <>
      <Field label={t('Department')} hint={t('Where the agent shows on the organization and project pages, and its room in the office.')}>
        {({ id, describedBy }) => (
          <Picker
            id={id}
            describedBy={describedBy}
            label={t('Department')}
            placeholder={t('Choose a department')}
            value={creating ? NEW : department}
            {...(departments.length > 8 ? { search: t('Search departments') } : {})}
            options={[...departments.map((d) => ({ value: d.id, label: departmentName(d) })), { value: NEW, label: t('New department…') }]}
            onChange={(v) => {
              setCreating(v === NEW);
              if (v !== NEW) pickDepartment(v);
            }}
          />
        )}
      </Field>
      {creating ? (
        <section aria-label={t('New department')} className="rounded-btn border border-line bg-subtle p-3">
          <DepartmentForm
            org={org}
            colours={data.colours}
            icons={data.icons}
            onCancel={() => setCreating(false)}
            onSaved={(d) => {
              setCreating(false);
              pickDepartment(d.id);
              onDepartment();
            }}
          />
        </section>
      ) : null}
    </>
  );

  // ---- The steps of Step by step ----

  const role = roleFromName(draft.name);
  const taken = data.existing.some((a) => a.role === role || roleFromName(a.name) === role);
  const nameError = !draft.name.trim() ? '' : !role ? t('Use English letters for the name, for example Willow.') : taken ? t('An agent here already has this name. Choose another.') : '';
  const models: PickerOption[] = tool.models.map((m) => ({ value: m.id, label: m.name, note: currentLocale() === 'ar' ? m.note_ar : m.note, ...(m.suggested ? { tag: <Badge>{t('Suggested')}</Badge> } : {}) }));
  const steps: { title: string; ready: boolean; body: ReactNode }[] = [
    {
      title: t('The job'),
      ready: !!draft.job.trim() && !!draft.kind,
      body: (
        <>
          <Field label={<Question>{t('What should this agent do for you?')}</Question>} hint={t('Write it as you would tell a new colleague.')}>
            {({ id, describedBy }) => <textarea id={id} dir={draft.job ? 'auto' : undefined} aria-describedby={describedBy} rows={3} maxLength={1500} value={draft.job} onChange={(e) => set({ job: e.target.value })} placeholder={t('For example: write our weekly newsletter from the product news.')} className={area} />}
          </Field>
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-1.5 p-0 text-[13px] font-semibold text-ink-2">{t('What kind of work is it?')}</legend>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {kinds().map(([k, Icon, label]) => (
                <label key={k} className={cn(card, cardTone(draft.kind === k), draft.kind === k && 'font-semibold text-lapis-ink')}>
                  <input type="radio" name="agent-kind" className="sr-only" checked={draft.kind === k} onChange={() => set({ kind: k, may: KINDS[k].may })} />
                  <Icon aria-hidden="true" size={18} className="flex-none" />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        </>
      ),
    },
    {
      title: t('Name and team'),
      ready: !!role && !nameError && !!department && !creating,
      body: (
        <>
          <Question>{t('Who is it?')}</Question>
          <Field label={t('Name')} error={nameError || null} hint={t('A short name in English letters. You and the agents call it by this name.')}>
            {({ id, describedBy, invalid }) => <Input id={id} dir="auto" aria-describedby={describedBy} aria-invalid={invalid || undefined} maxLength={40} value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="Willow" />}
          </Field>
          {departmentField}
        </>
      ),
    },
    {
      title: t('How it works'),
      ready: true,
      body: (
        <>
          <Question>{t('How should it work?')}</Question>
          {(
            [
              ['reads', t('What should it read or know first?'), t('For example: the product news file and our past newsletters.')],
              ['gives', t('What should it give you at the end?'), t('For example: a newsletter draft and three short posts.')],
              ['never', t('What should it never do?'), t('For example: never invent numbers or promise dates.')],
            ] as const
          ).map(([key, label, example]) => (
            <Field key={key} label={label} aside={<span className="font-normal text-muted">{t('optional')}</span>}>
              {({ id }) => <textarea id={id} dir={draft[key] ? 'auto' : undefined} rows={2} maxLength={1500} value={draft[key]} onChange={(e) => set({ [key]: e.target.value })} placeholder={example} className={area} />}
            </Field>
          ))}
        </>
      ),
    },
    {
      title: t('What it may do'),
      ready: true,
      body: (
        <fieldset className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
          <legend className="mb-3 p-0">
            <Question>{t('What may it do?')}</Question>
            <span className="text-[13px] text-muted">{t('You decide this, not the AI. It can never give itself more.')}</span>
          </legend>
          {(
            [
              [null, t('Read the project files'), t('Always on: it needs this to work.')],
              ['write', t('Write and change files'), t('For drafts, documents and code.')],
              ['web', t('Search the web'), t('To look things up.')],
              ['commands', t('Run commands on this computer'), t('For software work. Leave it off if you are not sure.')],
            ] as const
          ).map(([key, label, note]) => {
            const on = key === null || draft.may[key];
            return (
              <label key={label} className={cn(card, cardTone(on), key === null && 'cursor-default')}>
                <input type="checkbox" className="size-[18px] flex-none accent-lapis" checked={on} disabled={key === null} onChange={(e) => (key ? set({ may: { ...draft.may, [key]: e.target.checked } }) : undefined)} />
                <CardText title={label} note={note} />
              </label>
            );
          })}
        </fieldset>
      ),
    },
    {
      title: t('AI tool and model'),
      ready: true,
      body: (
        <>
          <Question>{t('Which AI runs it?')}</Question>
          <div className="grid items-start gap-3.5 sm:grid-cols-2">
            <Field label={t('AI tool')}>
              {({ id }) => (
                <Picker
                  id={id}
                  label={t('AI tool')}
                  search={t('Search AI tools')}
                  value={draft.tool}
                  options={toolOptions(ai.tools, ai.can_write)}
                  onChange={(v) => {
                    const next = ai.tools.find((x) => x.id === v)!;
                    if (next.id !== draft.tool) set({ tool: v, model: (next.models.find((m) => m.suggested) ?? next.models[0]!).id });
                  }}
                />
              )}
            </Field>
            <Field label={t('Model')}>{({ id }) => <Picker id={id} label={t('Model')} value={draft.model} options={models} onChange={(model) => set({ model })} />}</Field>
          </div>
          {!tool.installed && ai.can_write && tool.site ? (
            <p className="m-0 text-[13px] text-muted">
              {t('{tool} is not installed on this computer.', { tool: tool.name })}{' '}
              <a href={tool.site} target="_blank" rel="noreferrer">
                {t('How to install')}
              </a>
            </p>
          ) : null}
          {ai.default?.tool === draft.tool && ai.default.model === draft.model ? null : (
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm">
              <input type="checkbox" className="size-[18px] flex-none accent-lapis" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              {t('Use this tool and model by default in this organization')}
            </label>
          )}
          {changing ? null : (
            <fieldset className="m-0 min-w-0 border-0 p-0">
              <legend className="mb-1.5 p-0 text-[13px] font-semibold text-ink-2">{t('Who writes the instructions?')}</legend>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <label className={cn(card, cardTone(withAi && canWrite), !canWrite && 'cursor-not-allowed opacity-60')}>
                  <input type="radio" name="agent-writer" className="sr-only" disabled={!canWrite} checked={withAi && canWrite} onChange={() => setWithAi(true)} />
                  <MessageSquareText aria-hidden="true" size={18} className="flex-none" />
                  <CardText
                    title={t('AI, from my answers')}
                    note={canWrite ? t('Better and clearer. Sends your answers to {tool} and uses a little of your plan.', { tool: tool.name }) : ai.can_write ? t('Needs {tool} on this computer.', { tool: tool.name }) : t('Works in the office on your own computer.')}
                  />
                </label>
                <label className={cn(card, cardTone(!withAi || !canWrite))}>
                  <input type="radio" name="agent-writer" className="sr-only" checked={!withAi || !canWrite} onChange={() => setWithAi(false)} />
                  <FileText aria-hidden="true" size={18} className="flex-none" />
                  <CardText title={t('Without AI')} note={t('A ready template with your answers. Instant.')} />
                </label>
              </div>
            </fieldset>
          )}
        </>
      ),
    },
  ];
  const cur = steps[step]!;

  // ---- What the window shows ----

  const errors = <Problems problems={problems} message={message} />;
  const back = (onClick: () => void) => (
    <Button className="me-auto" onClick={onClick} disabled={busy}>
      {t('Back')}
    </Button>
  );
  const toStart = start.replace ? null : back(() => setView('start'));
  const next = (
    <Button variant="primary" disabled={busy || creating || !department || !text.trim()} onClick={() => review(withDepartment(text, department))}>
      {t('Next')}
    </Button>
  );
  const fileText = (
    <Field label={t('Agent file')}>
      {({ id }) => <textarea id={id} dir="ltr" value={text} onChange={(e) => setText(e.target.value)} rows={12} spellCheck={false} className={cn(area, 'font-mono text-[13px]')} />}
    </Field>
  );
  const screens: Record<View, { sub: string; body: ReactNode; footer: ReactNode }> = {
    start: {
      sub: t('How do you want to add it?'),
      body: (
        <div className="grid gap-3.5 sm:grid-cols-2">
          {ways().map(({ way: w, icon: Icon, title, note }, i) => (
            <button key={w} type="button" onClick={() => go(w)} className={cn('flex cursor-pointer flex-col items-start gap-2 rounded-card border p-4 text-start text-ink transition-colors hover:border-lapis', i ? 'border-line-strong bg-surface' : 'border-lapis bg-lapis-bg')}>
              <span className="flex w-full items-start justify-between gap-2">
                <span className={cn('grid size-10 place-items-center rounded-xl', i ? 'bg-band text-ink-2' : 'bg-lapis text-on-lapis')}>
                  <Icon aria-hidden="true" size={20} />
                </span>
                {i ? null : <Badge>{t('Easiest')}</Badge>}
              </span>
              <span className="text-[15px] font-semibold">{title}</span>
              <span className="text-[13px] text-muted">{note}</span>
            </button>
          ))}
        </div>
      ),
      footer: <Button onClick={leave}>{t('Cancel')}</Button>,
    },
    guided: {
      sub: changing ? cur.title : t('Question {n} of {total}', { n: formatNumber(step + 1), total: formatNumber(steps.length) }),
      body: (
        <>
          {changing ? null : <Progress titles={steps.map((s) => s.title)} at={step} />}
          {cur.body}
          {errors}
        </>
      ),
      footer: changing ? (
        <Button variant="primary" disabled={busy || !cur.ready} onClick={() => review(fileOf(agent?.body ?? '')).then((ok) => (ok ? setChanging(false) : undefined))}>
          {t('Done')}
        </Button>
      ) : (
        <>
          {back(() => (step ? setStep(step - 1) : setView('start')))}
          <Button variant="primary" disabled={busy || !cur.ready} onClick={() => (step < steps.length - 1 ? setStep(step + 1) : write())}>
            {step < steps.length - 1 ? t('Next') : t('Write the agent')}
          </Button>
        </>
      ),
    },
    writing: {
      sub: t('Writing the instructions'),
      body: (
        <div role="status" className="flex flex-col items-center gap-2 py-8 text-center">
          <LoaderCircle aria-hidden="true" size={36} className="mb-2 animate-spin text-lapis" />
          <Question>{t('{tool} is writing the instructions of {name}', { tool: tool.name, name: draft.name.trim() })}</Question>
          <span className="text-[13px] text-muted">{t('This can take a minute. You check them before anything is added.')}</span>
        </div>
      ),
      footer: (
        <>
          <Button
            className="me-auto"
            onClick={() => {
              writing.current?.abort();
              setView('guided');
            }}
          >
            {t('Stop')}
          </Button>
          <Button onClick={useTemplate}>{t('Use the template instead')}</Button>
        </>
      ),
    },
    failed: {
      sub: t('The instructions are not written yet'),
      body: (
        <>
          <FormMessage kind="error">
            <strong className="block">{failure?.title}</strong>
            <span dir="auto">{failure?.help}</span>
          </FormMessage>
          <p className="m-0 text-sm">{t('Your answers are safe. The template puts them in a ready file you can edit.')}</p>
        </>
      ),
      footer: (
        <>
          {back(() => setView('guided'))}
          <Button onClick={useTemplate}>{t('Use the template')}</Button>
          <Button variant="primary" onClick={write}>
            {t('Try again')}
          </Button>
        </>
      ),
    },
    copy: {
      sub: t('Copy an agent'),
      body: (
        <>
          <CopyWay
            org={org}
            data={data}
            onText={(x) => {
              setText(draft.department ? withDepartment(x, draft.department) : x);
              setProblems([]);
            }}
          />
          {text ? departmentField : null}
          {text ? <FormMessage kind="success">{t('The copy is ready. Next shows it before it is added.')}</FormMessage> : null}
          {errors}
          {problems.length ? fileText : null}
        </>
      ),
      footer: (
        <>
          {toStart}
          {next}
        </>
      ),
    },
    upload: {
      sub: t('Upload a file'),
      body: (
        <>
          <UploadWay
            name={fileName}
            onFile={(name, x) => {
              setFileName(name);
              setText(draft.department ? withDepartment(x, draft.department) : x);
              setProblems([]);
              setMessage('');
            }}
          />
          {text ? departmentField : null}
          {errors}
          {problems.length ? fileText : null}
        </>
      ),
      footer: (
        <>
          {toStart}
          {next}
        </>
      ),
    },
    paste: {
      sub: start.replace ? t('This agent needs a change before it can be saved') : t('Paste an agent file you received, for example in a chat app.'),
      body: (
        <>
          {fileText}
          {text.trim() ? departmentField : null}
          {errors}
        </>
      ),
      footer: (
        <>
          {toStart}
          {next}
        </>
      ),
    },
    review: {
      sub: start.replace ? t('Check it, then save it') : t('Check it, then add it'),
      body: agent ? (
        <Summary
          key={text}
          agent={agent}
          text={text}
          company={orgName}
          tools={ai.tools}
          written={guided ? written : null}
          stale={guided && written !== null && written.from !== answersKey(draft)}
          busy={busy}
          department={guided ? departmentLabel(departments, agent.department) : departmentField}
          onStep={
            guided
              ? (n) => {
                  setStep(n);
                  setChanging(true);
                  setView('guided');
                }
              : null
          }
          onWriteAgain={write}
          onText={(x) => {
            void review(x);
          }}
          onFile={(x) => {
            // Edited by hand: from now on the file is the truth, not the answers.
            setWay('paste');
            void review(x);
          }}
        />
      ) : (
        <>
          {busy ? <p className="m-0 text-sm text-muted">{t('Reading the agent')}</p> : null}
          {errors}
          {!busy ? fileText : null}
        </>
      ),
      footer: (
        <>
          {start.replace ? <Button className="me-auto" onClick={leave} disabled={busy}>{t('Cancel')}</Button> : back(() => { setAgent(null); setView(way); })}
          {agent ? (
            <Button variant="primary" disabled={busy || creating} onClick={save}>
              {start.replace ? t('Save') : t('Add agent')}
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || !text.trim()} onClick={() => { setWay('paste'); void review(text); }}>
              {t('Check')}
            </Button>
          )}
        </>
      ),
    },
  };
  const screen = screens[view];

  return (
    <>
      <Dialog open wide onClose={leave} title={start.replace ? t('Edit the agent') : t('Add an agent')} sub={screen.sub} footer={screen.footer}>
        <div ref={content} tabIndex={-1} className="flex flex-col gap-4 outline-none">
          {screen.body}
          {view === 'review' && agent ? errors : null}
        </div>
      </Dialog>
      <ConfirmDialog open={leaving} title={start.replace ? t('Leave without saving?') : t('Leave without adding the agent?')} confirmLabel={t('Leave')} onClose={() => setLeaving(false)} onConfirm={onClose}>
        {t('What you wrote here is not kept.')}
      </ConfirmDialog>
    </>
  );
}

function departmentLabel(departments: CustomAgentsData['departments'], id: string): string {
  const d = departments.find((x) => x.id === id);
  return d ? departmentName(d) : id;
}

/** The tools as the list shows them: on this computer first, then the others Deir works with, then the ones to come. */
function toolOptions(tools: AiTool[], local: boolean): PickerOption[] {
  const option = (x: AiTool, group: string, tag: string): PickerOption => ({
    value: x.id,
    label: x.name,
    group,
    disabled: !x.works,
    mark: <Letter name={x.name} />,
    ...(tag ? { tag: <span className="flex-none text-xs text-muted">{tag}</span> } : {}),
  });
  return [
    ...tools.filter((x) => x.works && x.installed).map((x) => option(x, t('On this computer'), '')),
    ...tools.filter((x) => x.works && !x.installed).map((x) => option(x, t('Works with Deir'), local ? t('not installed') : '')),
    ...tools.filter((x) => !x.works).map((x) => option(x, t('Coming soon'), x.installed ? t('found on this computer') : '')),
  ];
}

/** A tool's mark: its first letter. Most owners allow their logo only with written permission. */
function Letter({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="grid size-7 flex-none place-items-center rounded-lg bg-band text-xs font-semibold text-ink-2">
      {name[0]}
    </span>
  );
}

function Question({ children }: { children: ReactNode }) {
  return <span className="block text-base font-semibold leading-6 text-ink">{children}</span>;
}

function CardText({ title, note }: { title: string; note: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="font-semibold text-ink">{title}</span>
      <span className="text-[13px] text-muted">{note}</span>
    </span>
  );
}

function Progress({ titles, at }: { titles: string[]; at: number }) {
  return (
    <ol className="m-0 grid list-none grid-cols-5 gap-2 p-0">
      {titles.map((title, i) => (
        <li key={title} aria-current={i === at ? 'step' : undefined} className="flex min-w-0 flex-col gap-1.5">
          <span className={cn('h-1 rounded-full', i <= at ? 'bg-lapis' : 'bg-band')} />
          <span className={cn('text-xs max-sm:sr-only', i === at ? 'font-semibold text-ink' : 'text-muted')}>{title}</span>
        </li>
      ))}
    </ol>
  );
}

function Problems({ problems, message }: { problems: AgentFileProblem[]; message: string }) {
  if (!problems.length && !message) return null;
  return (
    <div role="alert" className="rounded-btn bg-ochre-bg px-3 py-2 text-[13px] text-ochre">
      {problems.length ? (
        <>
          {t('The agent file has problems:')}
          <ul className="m-0 mt-1 list-disc ps-5">
            {problems.map((p, i) => (
              <li key={i}>
                <span dir="ltr" className="font-mono">{p.field}</span>: {p.message}
              </li>
            ))}
          </ul>
        </>
      ) : (
        message
      )}
    </div>
  );
}

function UploadWay({ name, onFile }: { name: string; onFile: (name: string, text: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState('');
  const take = async (f: File | undefined) => {
    if (!f) return;
    setError('');
    if (!/\.(md|markdown|txt)$/i.test(f.name)) return setError(t('Choose a .md or .txt file.'));
    if (f.size > MAX_BYTES) return setError(t('The file is larger than 32 KB.'));
    onFile(f.name, await f.text());
  };
  const choose = () => input.current?.click();
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        aria-label={t('Agent file (.md)')}
        onChange={(e) => {
          void take(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void take(e.dataTransfer.files[0]);
        }}
        className={cn('flex items-center gap-3 rounded-card border-2 border-dashed', over ? 'border-lapis bg-lapis-bg' : 'border-line-strong bg-subtle', name ? 'p-3.5' : 'flex-col px-4 py-8 text-center')}
      >
        {name ? (
          <>
            <FileText aria-hidden="true" size={22} className="flex-none text-lapis-ink" />
            <span dir="ltr" className="min-w-0 flex-auto truncate text-start text-sm font-semibold text-ink rtl:text-end">
              {name}
            </span>
            <Button size="sm" onClick={choose}>
              {t('Choose another')}
            </Button>
          </>
        ) : (
          <>
            <span className="grid size-11 place-items-center rounded-xl bg-lapis text-on-lapis">
              <Upload aria-hidden="true" size={22} />
            </span>
            <span className="text-base font-semibold text-ink">{t('Drop the agent file here')}</span>
            <span className="text-[13px] text-muted">{t('or')}</span>
            <Button variant="primary" onClick={choose}>
              {t('Choose a file')}
            </Button>
            <span className="text-xs text-muted">{t('A .md or .txt file, up to 32 KB')}</span>
          </>
        )}
      </div>
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
    </>
  );
}

function CopyWay({ org, data, onText }: { org: string; data: CustomAgentsData; onText: (text: string) => void }) {
  const [from, setFrom] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const role = roleFromName(name);
  const taken = data.existing.some((a) => a.role === role || roleFromName(a.name) === role);
  const nameError = !name.trim() ? '' : !role ? t('Use English letters for the name, for example Willow.') : taken ? t('An agent here already has this name. Choose another.') : '';
  // The copy is made as soon as both answers are there, and again when one changes.
  useEffect(() => {
    onText('');
    setError('');
    if (!from || !role || taken) return;
    let live = true;
    const wait = setTimeout(() => {
      agentsApi.fileOf(org, from).then(
        (r) => live && onText(renameAgentFile(r.text, role, name.trim())),
        (e: unknown) => live && setError(errorMessage(e)),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(wait);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, name]);
  return (
    <>
      <Field label={t('Start from')}>
        {({ id }) => (
          <Picker
            id={id}
            label={t('Start from')}
            search={t('Search agents')}
            placeholder={t('Choose an agent')}
            value={from}
            options={data.existing.map((a) => ({ value: a.role, label: a.name, note: a.description }))}
            onChange={setFrom}
          />
        )}
      </Field>
      <Field label={t('Name of the copy')} error={nameError || null}>
        {({ id, invalid }) => <Input id={id} dir="auto" aria-invalid={invalid || undefined} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Willow" />}
      </Field>
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
    </>
  );
}

/** The agent in plain words, with what can still be changed. Nothing is saved until the button under it. */
function Summary({ agent, text, company, tools, written, stale, busy, department, onStep, onWriteAgain, onText, onFile }: { agent: CheckedAgent; text: string; company: string; tools: AiTool[]; written: { by: 'ai' | 'template' } | null; stale: boolean; busy: boolean; department: ReactNode; onStep: ((step: number) => void) | null; onWriteAgain: () => void; onText: (text: string) => void; onFile: (text: string) => void }) {
  const id = useId();
  const [body, setBody] = useState<string | null>(null);
  const [file, setFile] = useState(text);
  const { may, not } = allowed(agent);
  const comma = currentLocale() === 'ar' ? '، ' : ', ';
  // Only Claude Code runs agents today, so the file does not name a tool; its models are the ones listed here.
  const tool = tools.find((x) => x.works)!;
  const model = tool.models.find((m) => m.id === agent.tier);
  const change = (step: number, what: string) =>
    onStep ? (
      <Button variant="link" className="text-[13px]" disabled={busy} aria-label={t('Change: {what}', { what })} onClick={() => onStep(step)}>
        {t('Change')}
      </Button>
    ) : null;
  return (
    <>
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="grid size-12 flex-none place-items-center rounded-2xl bg-gold-bg font-display text-2xl text-gold-ink">
          {agent.name[0]}
        </span>
        <div className="flex min-w-0 flex-auto flex-col">
          <Question>{agent.name}</Question>
          {onStep ? <span className="text-[13px] text-muted">{department}</span> : null}
        </div>
        {change(1, t('Name and team'))}
      </div>
      {onStep ? null : department}
      <dl className="m-0 flex flex-col">
        <Row label={t('Job')} action={change(0, t('Job'))}>
          <span dir="auto">{agent.description}</span>
        </Row>
        <Row label={t('It may')} action={change(3, t('It may'))}>
          {may.join(comma)}
          {not.length ? <span className="block text-muted">{t('Not allowed: {list}', { list: not.join(comma) })}</span> : null}
        </Row>
        <Row label={t('AI')} action={change(4, t('AI'))}>
          {onStep ? (
            <bdi>{`${tool.name} · ${model?.name ?? agent.tier}`}</bdi>
          ) : (
            <Picker
              id={`${id}-model`}
              label={t('Model')}
              value={agent.tier}
              disabled={busy}
              options={tool.models.map((m) => ({ value: m.id, label: `${tool.name} · ${m.name}`, note: currentLocale() === 'ar' ? m.note_ar : m.note }))}
              onChange={(m) => onText(withModel(text, m))}
            />
          )}
        </Row>
      </dl>
      {stale ? (
        <div className="flex flex-wrap items-center gap-3 rounded-btn bg-gold-bg px-3 py-2 text-[13px] text-gold-ink">
          <span className="min-w-0 flex-auto">{t('Your answers changed after these instructions were written.')}</span>
          <Button size="sm" onClick={onWriteAgain} disabled={busy}>
            {t('Write them again')}
          </Button>
        </div>
      ) : null}
      <section aria-labelledby={`${id}-ins`} className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <h3 id={`${id}-ins`} className="m-0 font-sans text-[13px] font-semibold text-ink-2">
            {t('Instructions')}
          </h3>
          {written ? <Badge>{written.by === 'ai' ? t('written by AI') : t('from the template')}</Badge> : null}
          <span className="ms-auto">
            {body === null ? (
              <Button variant="link" className="text-[13px]" disabled={busy} onClick={() => setBody(agent.body)} aria-label={t('Edit the instructions')}>
                {t('Edit')}
              </Button>
            ) : (
              <span className="flex gap-3">
                <Button variant="link" className="text-[13px]" onClick={() => setBody(null)}>
                  {t('Cancel')}
                </Button>
                <Button variant="link" className="text-[13px]" disabled={busy || !body.trim()} onClick={() => onText(withInstructions(text, body))}>
                  {t('Done')}
                </Button>
              </span>
            )}
          </span>
        </div>
        {body === null ? (
          <div dir="auto" tabIndex={0} aria-labelledby={`${id}-ins`} className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-btn border border-line bg-subtle px-3 py-2.5 text-sm text-ink [overflow-wrap:anywhere]">
            {readable(agent.body, agent.name, company)}
          </div>
        ) : (
          <textarea dir="auto" aria-labelledby={`${id}-ins`} aria-describedby={`${id}-hint`} rows={12} value={body} onChange={(e) => setBody(e.target.value)} className={area} />
        )}
        <span id={`${id}-hint`} className="text-xs text-muted">
          {body === null ? t('Read them once: this is what the agent will follow.') : t('{{name}}, {{company}} and {{project}} are filled in for each project.')}
        </span>
      </section>
      <details className="rounded-btn border border-line px-3 py-2">
        <summary className="cursor-pointer text-[13px] font-semibold text-ink-2">{t('See the agent file')}</summary>
        <div className="mt-2 flex flex-col gap-2">
          <textarea dir="ltr" aria-label={t('Agent file')} rows={12} spellCheck={false} value={file} onChange={(e) => setFile(e.target.value)} className={cn(area, 'font-mono text-[13px]')} />
          <Button size="sm" className="self-end" disabled={busy || file === text || !file.trim()} onClick={() => onFile(file)}>
            {t('Use this text')}
          </Button>
        </div>
      </details>
      <p className="m-0 flex items-start gap-2 text-[13px] text-muted">
        <ShieldCheck aria-hidden="true" size={17} className="mt-0.5 flex-none text-malachite" />
        <span>
          {written?.by === 'ai' ? `${t('What it may do comes from your answers. The AI wrote only the instructions.')} ` : ''}
          {t('Deir’s safety rules always apply: it cannot approve work, read secrets or push to protected branches.')}
        </span>
      </p>
    </>
  );
}

function Row({ label, action, children }: { label: string; action: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 border-t border-line py-3 text-sm max-sm:grid-cols-[minmax(0,1fr)_auto]">
      <dt className="text-muted">{label}</dt>
      <dd className="m-0 min-w-0 text-ink [overflow-wrap:anywhere] max-sm:order-last max-sm:col-span-2">{children}</dd>
      {action}
    </div>
  );
}
