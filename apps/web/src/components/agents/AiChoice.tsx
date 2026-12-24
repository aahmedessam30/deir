// The AI tool and model of an agent, the same in "Add an agent" and in "Edit": a searchable list of the tools (the
// ones to come are listed, but cannot be picked) and the tool's models. Also which projects a change reaches.
import { currentLocale, t } from '../../lib/i18n';
import { Badge } from '../ui/badge';
import { Field } from '../ui/input';
import { Picker, type PickerOption } from '../ui/picker';
import type { AgentProject, AiTool } from './custom-agents-api';

const suggested = (tool: AiTool | undefined) => (tool?.models.find((m) => m.suggested) ?? tool?.models[0])?.id ?? '';

/** `local`: the office runs on the reader's own computer, so it knows which tools are installed there. */
export function AiChoiceFields({ tools, local, tool: id, model, disabled, onChange }: { tools: AiTool[]; local: boolean; tool: string; model: string; disabled?: boolean; onChange: (choice: { tool: string; model: string }) => void }) {
  const tool = tools.find((x) => x.id === id);
  const models: PickerOption[] = (tool?.models ?? []).map((m) => ({ value: m.id, label: m.name, note: currentLocale() === 'ar' ? m.note_ar : m.note, ...(m.suggested ? { tag: <Badge>{t('Suggested')}</Badge> } : {}) }));
  return (
    <>
      <div className="grid items-start gap-3.5 sm:grid-cols-2">
        <Field label={t('AI tool')}>
          {({ id: field }) => (
            <Picker
              id={field}
              label={t('AI tool')}
              search={t('Search AI tools')}
              placeholder={id}
              value={id}
              disabled={disabled === true}
              options={toolOptions(tools, local)}
              onChange={(v) => (v === id ? undefined : onChange({ tool: v, model: suggested(tools.find((x) => x.id === v)) }))}
            />
          )}
        </Field>
        <Field label={t('Model')}>
          {({ id: field }) => <Picker id={field} label={t('Model')} placeholder={model} value={model} disabled={disabled === true || !models.length} options={models} onChange={(m) => onChange({ tool: id, model: m })} />}
        </Field>
      </div>
      {tool && !tool.installed && local && tool.site ? (
        <p className="m-0 text-[13px] text-muted">
          {t('{tool} is not installed on this computer.', { tool: tool.name })}{' '}
          <a href={tool.site} target="_blank" rel="noreferrer">
            {t('How to install')}
          </a>
        </p>
      ) : null}
      {tool?.works && tool.id !== 'claude-code' ? <p className="m-0 text-[13px] text-muted">{t('{tool} works in its own sandbox: no network, no commits. It can always run commands there, and Deir’s safety rules do not check each one, so read its changes.', { tool: tool.name })}</p> : null}
    </>
  );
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

const names = (list: AgentProject[]) => list.map((p) => p.name).join(t(', '));

/** Which open sessions must be reopened before a change to this agent reaches them; empty when none is open. */
export function reopenText(role: string, projects: AgentProject[]): string {
  const open = projects.filter((p) => p.open_sessions && p.agents.includes(role));
  return open.length ? t('Close and reopen the Claude Code sessions in {projects}, so they load the changes.', { projects: names(open) }) : '';
}

/** Said before saving: the projects a change to this agent reaches. */
export function ProjectsNote({ role, projects }: { role: string; projects: AgentProject[] }) {
  const used = projects.filter((p) => p.agents.includes(role));
  const reopen = reopenText(role, projects);
  return (
    <div className="flex flex-col gap-1 rounded-btn border border-line bg-subtle px-3 py-2.5 text-[13px] text-ink-2">
      <span>{used.length ? t('Saving updates this agent in: {projects}.', { projects: names(used) }) : t('No project on this computer uses this agent now.')}</span>
      {reopen ? <span>{reopen}</span> : null}
    </div>
  );
}
