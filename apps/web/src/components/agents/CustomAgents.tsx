// The Team page's Custom agents card: what an agent file is, the custom agents with their
// permissions, and four ways to add one (upload a file, paste its text, copy an existing agent, or a guided
// form), into a department of the organization or a new one. Every way ends in an agent file the server checks and saves; owners and admins only.
import { useState, type ReactNode } from 'react';
import { ApiError } from '../../lib/api';
import { formatNumber, t, tp } from '../../lib/i18n';
import { toast } from '../../lib/toast';
import type { useApi } from '../../hooks/useApi';
import { departmentName } from '../../lib/department-name';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardHeader } from '../ui/card';
import { ConfirmDialog, Dialog } from '../ui/dialog';
import { Field, FormMessage, Input, Select } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { ErrorState, LoadingState } from '../work/ui';
import { departmentOf, withDepartment } from './agent-file-text';
import { DepartmentForm } from './Department';
import { agentFileFromForm, agentsApi, renameAgentFile, roleFromName, type AgentFileProblem, type AgentForm, type CustomAgent, type CustomAgentsData } from './custom-agents-api';

type Way = 'upload' | 'paste' | 'copy' | 'guided';

/** The last choice of the department list: make one. (Not an id: those are lowercase letters, digits and dashes.) */
const NEW = '+new';

const area = 'w-full rounded-btn border border-line-strong bg-surface px-3 py-2 font-mono text-[13px] text-ink';

/** The fields of an agent file, in the order the format lists them. */
function fieldRows(): [string, string][] {
  return [
    ['role', t('Required. A lowercase id (letters, digits, dashes) that no other agent uses.')],
    ['name', t('Required. The name you and the agents call it by.')],
    ['description', t('Required. One line: what it does.')],
    ['department', t('Required. The id of a department of this organization.')],
    ['tier', t('Optional. The model: opus, sonnet (default) or haiku.')],
    ['tools', t('Optional. The only tools it may use. Empty means every tool.')],
    ['disallowed_tools', t('Optional. Tools it may never use.')],
    ['permission_mode', t('Optional. default asks you as usual; plan only reads and plans.')],
    ['capabilities', t('Optional. Its skills come from these, under the same rules as the built-in agents.')],
    ['writes', t('Optional. The files it writes in a feature folder.')],
  ];
}

function permissionLine(a: CustomAgent): string {
  const parts = [a.tools.length ? t('tools: {list}', { list: a.tools.join(', ') }) : t('every tool')];
  if (a.disallowed_tools.length) parts.push(t('never: {list}', { list: a.disallowed_tools.join(', ') }));
  if (a.permission_mode === 'plan') parts.push(t('plan mode (reads and plans only)'));
  return parts.join(' · ');
}

/** What "Add an agent" opens with: an empty file (for one department, or any), or a custom agent's file to change. */
export interface AgentStart {
  text: string;
  replace: boolean;
  department?: string;
}

export function CustomAgentsCard({ org, list, onAdd, onChanged }: { org: string; list: ReturnType<typeof useApi<CustomAgentsData>>; onAdd: (start: AgentStart) => void; onChanged: () => void }) {
  const { data, error, loading, reload } = list;
  const inDepartment = (id: string) => {
    const d = data?.departments.find((x) => x.id === id);
    return d ? departmentName(d) : t('none yet');
  };
  const [removing, setRemoving] = useState<CustomAgent | null>(null);
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState('');

  return (
    <Card aria-label={t('Custom agents')}>
      <CardHeader
        title={t('Custom agents')}
        note={data ? tp(data.agents.length, '{n} custom agent', '{n} custom agents') : undefined}
        action={
          data?.can_manage ? (
            <Button size="sm" variant="primary" onClick={() => onAdd({ text: '', replace: false })}>
              {t('Add an agent')}
            </Button>
          ) : undefined
        }
      />
      <p className="m-0 text-[13px] text-ink-2">
        {t('Agents you add yourself work like the built-in ones: Deir renders them into each project, picks their skills under the same rules, and its guard applies to them. Only people add or change them; agents never can.')}
      </p>
      {error && !data ? <ErrorState message={error} onRetry={reload} /> : null}
      {loading && !data ? <LoadingState label={t('Loading the custom agents')} /> : null}
      {data ? (
        <>
          <FormatHelp format={data.format} />
          {data.agents.length ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {data.agents.map((a) => (
                <li key={a.role} className="flex flex-wrap items-start gap-x-3 gap-y-1 border-t border-line py-3">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="font-semibold text-ink">{a.name}</span>
                      <span className="font-mono text-xs text-muted">{a.role}</span>
                      <Badge>{a.tier}</Badge>
                      <span className="text-xs text-muted">{t('Department: {name}', { name: inDepartment(a.department) })}</span>
                      {!a.enabled ? <Badge tone="waiting">{t('off')}</Badge> : null}
                    </div>
                    <span className="text-[13px] text-ink-2">{a.description}</span>
                    <span className="text-xs text-muted">{permissionLine(a)}</span>
                  </div>
                  {data.can_manage ? (
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => onAdd({ text: a.text, replace: true })}>
                        {t('Edit')}
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => setRemoving(a)}>
                        {t('Remove')}
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-[13px] text-muted">{t('No custom agents yet.')}</p>
          )}
          {data.problems.map((p) => (
            <FormMessage key={p.file} kind="error">
              {t('{file} is not used: {problems}', { file: p.file, problems: p.problems.map((x) => `${x.field}: ${x.message}`).join('; ') })}
            </FormMessage>
          ))}
          {!data.can_manage ? <p className="m-0 text-xs text-muted">{t('Owners and admins add and change custom agents.')}</p> : null}
          <ConfirmDialog
            open={removing !== null}
            title={t('Remove {name}?', { name: removing?.name ?? '' })}
            confirmLabel={t('Remove')}
            busy={busy}
            onClose={() => {
              setRemoving(null);
              setRemoveError('');
            }}
            onConfirm={async () => {
              if (!removing) return;
              setBusy(true);
              try {
                await agentsApi.remove(org, removing.role);
                toast({ kind: 'success', text: t('{name} was removed.', { name: removing.name }) });
                setRemoving(null);
                onChanged();
              } catch (e) {
                setRemoveError(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('Its file is deleted and every project of this organization is rendered again without it.')}
            {removeError ? <FormMessage kind="error">{removeError}</FormMessage> : null}
          </ConfirmDialog>
        </>
      ) : null}
    </Card>
  );
}

function FormatHelp({ format }: { format: string }) {
  return (
    <details className="rounded-btn border border-line bg-subtle px-3 py-2">
      <summary className="cursor-pointer text-[13px] font-semibold text-ink">{t('The agent file format')}</summary>
      <div className="mt-2 flex flex-col gap-2 text-[13px] text-ink-2">
        <p className="m-0">{t('A Markdown file: settings between two --- lines, then the agent\'s instructions. {{name}}, {{company}} and {{project}} are filled in for each project.')}</p>
        <dl className="m-0 grid grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-[max-content_1fr]">
          {fieldRows().map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-mono text-xs text-ink">{k}</dt>
              <dd className="m-0">{v}</dd>
            </div>
          ))}
        </dl>
        <pre dir="ltr" className="m-0 max-h-64 overflow-auto rounded-btn border border-line bg-surface p-3 text-start font-mono text-xs text-ink">{format}</pre>
      </div>
    </details>
  );
}

function Problems({ problems, message }: { problems: AgentFileProblem[]; message: string }) {
  if (!problems.length && !message) return null;
  return (
    <FormMessage kind="error">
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
    </FormMessage>
  );
}

export function AddAgentDialog({ org, data, start, onDepartment, onClose, onSaved }: { org: string; data: CustomAgentsData; start: AgentStart; onDepartment: () => void; onClose: () => void; onSaved: () => void }) {
  const [way, setWay] = useState<Way>(start.text ? 'paste' : 'upload');
  const [text, setText] = useState(start.text);
  // The chosen department; until one is chosen, the one the file names (when the organization has it).
  const [chosen, setChosen] = useState(start.department ?? '');
  const [creating, setCreating] = useState(false);
  const departments = data.departments.filter((d) => d.id !== 'leadership'); // Horus leads alone
  const named = departmentOf(text);
  const department = chosen || (departments.some((d) => d.id === named) ? named : '');
  const put = (next: string) => setText(chosen ? withDepartment(next, chosen) : next);
  // Typing or pasting: a department the file names wins; a file that names none keeps the chosen one (added when it is sent).
  const edit = (next: string) => {
    setText(next);
    if (departments.some((d) => d.id === departmentOf(next))) setChosen('');
  };
  const choose = (id: string) => {
    setChosen(id);
    setText(withDepartment(text, id));
  };
  const [problems, setProblems] = useState<AgentFileProblem[]>([]);
  const [message, setMessage] = useState('');
  const [checked, setChecked] = useState('');
  const [busy, setBusy] = useState(false);

  async function send(check: boolean) {
    setBusy(true);
    setProblems([]);
    setMessage('');
    setChecked('');
    try {
      const r = await agentsApi.save(org, chosen ? withDepartment(text, chosen) : text, { replace: start.replace, check });
      if (check) setChecked(t('The file is valid: {name} ({role}).', { name: r.agent.name, role: r.agent.role }));
      else {
        toast({ kind: 'success', text: start.replace ? t('The agent is saved.') : t('The agent is in the organization. Add it to a project from that project’s page.') });
        onSaved();
      }
    } catch (e) {
      const list = e instanceof ApiError && Array.isArray(e.details.problems) ? (e.details.problems as AgentFileProblem[]) : [];
      setProblems(list);
      setMessage(list.length ? '' : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const editor = (
    <Field label={t('Agent file')} hint={t('Check it before you add it; you can change anything here.')}>
      {({ id, describedBy }) => (
        <textarea id={id} dir="ltr" aria-describedby={describedBy} value={text} onChange={(e) => edit(e.target.value)} rows={12} spellCheck={false} className={area} />
      )}
    </Field>
  );

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={start.replace ? t('Edit the agent') : t('Add an agent')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </Button>
          <Button onClick={() => send(true)} disabled={busy || creating || !department || !text.trim()}>
            {t('Check')}
          </Button>
          <Button variant="primary" onClick={() => send(false)} disabled={busy || creating || !department || !text.trim()}>
            {start.replace ? t('Save') : t('Add agent')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!start.replace ? (
          <Segmented<Way>
            label={t('How to add the agent')}
            size="md"
            value={way}
            onChange={setWay}
            options={[
              { value: 'upload', label: t('Upload a file') },
              { value: 'paste', label: t('Paste the text') },
              { value: 'copy', label: t('Copy an agent') },
              { value: 'guided', label: t('Step by step') },
            ]}
            className="grid grid-cols-2 sm:flex"
          />
        ) : null}
        <Field label={t('Department')} hint={t('Where the agent shows on the organization and project pages, and its room in the office.')}>
          {({ id, describedBy }) => (
            <Select id={id} aria-describedby={describedBy} value={creating ? NEW : department} onChange={(e) => (e.target.value === NEW ? setCreating(true) : (setCreating(false), choose(e.target.value)))}>
              <option value="" disabled>
                {t('Choose a department')}
              </option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {departmentName(d)}
                </option>
              ))}
              <option value={NEW}>{t('New department…')}</option>
            </Select>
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
                choose(d.id);
                onDepartment();
              }}
            />
          </section>
        ) : null}
        {way === 'upload' && !start.replace ? <UploadWay onText={put} /> : null}
        {way === 'copy' && !start.replace ? <CopyWay org={org} data={data} onText={put} /> : null}
        {way === 'guided' && !start.replace ? <GuidedWay data={data} onText={put} /> : null}
        {way === 'paste' || start.replace ? <p className="m-0 text-[13px]">{t('Paste an agent file you received, for example in a chat app.')}</p> : null}
        {editor}
        <Problems problems={problems} message={message} />
        {checked ? <FormMessage kind="success">{checked}</FormMessage> : null}
      </div>
    </Dialog>
  );
}

function UploadWay({ onText }: { onText: (text: string) => void }) {
  const [error, setError] = useState('');
  return (
    <Field label={t('Agent file (.md)')} error={error || null} hint={t('Its text opens below, to check before you add it.')}>
      {({ id, describedBy }) => (
        <input
          id={id}
          type="file"
          accept=".md,.markdown,.txt,text/markdown,text/plain"
          aria-describedby={describedBy}
          className="text-sm"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            setError('');
            if (!f) return;
            if (f.size > 32 * 1024) {
              setError(t('The file is larger than 32 KB.'));
              return;
            }
            onText(await f.text());
          }}
        />
      )}
    </Field>
  );
}

function CopyWay({ org, data, onText }: { org: string; data: CustomAgentsData; onText: (text: string) => void }) {
  const [from, setFrom] = useState(data.existing[0]?.role ?? '');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      <Field label={t('Start from')}>
        {({ id }) => (
          <Select id={id} value={from} onChange={(e) => setFrom(e.target.value)}>
            {data.existing.map((a) => (
              <option key={a.role} value={a.role}>
                {a.name} ({a.role})
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={t('Name of the copy')}>{({ id }) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="Willow" />}</Field>
      <Button
        disabled={!from || !roleFromName(name)}
        onClick={async () => {
          setError('');
          try {
            const r = await agentsApi.fileOf(org, from);
            onText(renameAgentFile(r.text, roleFromName(name), name.trim()));
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          }
        }}
      >
        {t('Make a copy')}
      </Button>
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
    </div>
  );
}

const EMPTY: AgentForm = { name: '', role: '', description: '', tier: 'sonnet', capabilities: [], writes: '', tools: ['Read', 'Grep', 'Glob'], disallowed: [], permission_mode: 'default', body: '' };

function Checks({ label, items, value, onChange }: { label: string; items: string[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-[13px] font-semibold text-ink-2">{label}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {items.map((i) => (
          <label key={i} className="inline-flex items-center gap-1.5 text-[13px]">
            <input type="checkbox" className="size-4 accent-lapis" checked={value.includes(i)} onChange={(e) => onChange(e.target.checked ? [...value, i] : value.filter((x) => x !== i))} />
            <span dir="ltr" className="font-mono">{i}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function GuidedWay({ data, onText }: { data: CustomAgentsData; onText: (text: string) => void }) {
  const [step, setStep] = useState(0);
  const [f, setF] = useState<AgentForm>(EMPTY);
  const set = (patch: Partial<AgentForm>) => setF((x) => ({ ...x, ...patch }));
  const steps: { title: string; body: ReactNode; ready: boolean }[] = [
    {
      title: t('Who it is'),
      ready: !!f.name.trim() && !!f.role && !!f.description.trim(),
      body: (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('Name')}>{({ id }) => <Input id={id} value={f.name} onChange={(e) => set({ name: e.target.value, role: roleFromName(e.target.value) })} placeholder="Willow" />}</Field>
          <Field label={t('Role id')} hint={t('Made from the name; you can change it.')}>
            {({ id, describedBy }) => <Input id={id} dir="ltr" aria-describedby={describedBy} value={f.role} onChange={(e) => set({ role: e.target.value })} placeholder="data-analyst" />}
          </Field>
          <Field label={t('What it does (one line)')} className="sm:col-span-2">
            {({ id }) => <Input id={id} value={f.description} onChange={(e) => set({ description: e.target.value })} />}
          </Field>
          <Field label={t('Model')}>
            {({ id }) => (
              <Select id={id} value={f.tier} onChange={(e) => set({ tier: e.target.value })}>
                <option value="opus">opus</option>
                <option value="sonnet">sonnet</option>
                <option value="haiku">haiku</option>
              </Select>
            )}
          </Field>
        </div>
      ),
    },
    {
      title: t('Permissions'),
      ready: true,
      body: (
        <div className="flex flex-col gap-3">
          <Checks label={t('Tools it may use (none checked: every tool)')} items={data.tools} value={f.tools} onChange={(v) => set({ tools: v, disallowed: f.disallowed.filter((x) => !v.includes(x)) })} />
          <Checks label={t('Tools it may never use')} items={data.tools.filter((x) => !f.tools.includes(x))} value={f.disallowed} onChange={(v) => set({ disallowed: v })} />
          <Segmented<string>
            label={t('Permission mode')}
            value={f.permission_mode}
            onChange={(v) => set({ permission_mode: v })}
            options={[
              { value: 'default', label: t('Ask me as usual') },
              { value: 'plan', label: t('Read and plan only') },
            ]}
          />
          <p className="m-0 text-xs text-muted">{t('Deir\'s guard applies on top: no pushing to protected branches, no approvals, no secrets, no changing agent files.')}</p>
        </div>
      ),
    },
    {
      title: t('Skills and files'),
      ready: true,
      body: (
        <div className="flex flex-col gap-3">
          <Checks label={t('Capabilities (its skills come from these)')} items={data.capabilities} value={f.capabilities} onChange={(v) => set({ capabilities: v })} />
          <Field label={t('Files it writes (comma separated)')}>{({ id }) => <Input id={id} dir="ltr" value={f.writes} onChange={(e) => set({ writes: e.target.value })} placeholder="analysis.md" />}</Field>
        </div>
      ),
    },
    {
      title: t('Instructions'),
      ready: !!f.body.trim(),
      body: (
        <Field label={t('What it does, what it reads and what it writes')} hint={t('{{name}}, {{company}} and {{project}} are filled in for each project.')}>
          {({ id, describedBy }) => (
            <textarea
              id={id}
              aria-describedby={describedBy}
              rows={6}
              value={f.body}
              onChange={(e) => set({ body: e.target.value })}
              placeholder={'You are {{name}}, the data analyst at {{company}}, working on {{project}}.'}
              className={area}
            />
          )}
        </Field>
      ),
    },
  ];
  const cur = steps[step]!;
  return (
    <section aria-label={t('Step by step')} className="flex flex-col gap-3 rounded-btn border border-line p-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-xs text-muted">{t('Step {n} of {total}', { n: formatNumber(step + 1), total: formatNumber(steps.length) })}</span>
        <h3 className="m-0 text-sm font-semibold">{cur.title}</h3>
      </div>
      {cur.body}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" disabled={step === 0} onClick={() => setStep(step - 1)}>
          {t('Back')}
        </Button>
        {step < steps.length - 1 ? (
          <Button size="sm" disabled={!cur.ready} onClick={() => setStep(step + 1)}>
            {t('Next')}
          </Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!steps.every((s) => s.ready)} onClick={() => onText(agentFileFromForm(f))}>
            {t('Write the agent file')}
          </Button>
        )}
      </div>
    </section>
  );
}
