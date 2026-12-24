// The AI tool, model and effort of an agent, the same in "Add an agent" and in "Edit": a searchable list of the tools
// (the ones to come are listed, but cannot be picked), the tool's models with each exact version, and the effort
// levels the chosen model has. Also which projects a change reaches.
import { currentLocale, t } from '../../lib/i18n';
import { Badge } from '../ui/badge';
import { Field } from '../ui/input';
import { Picker, type PickerOption } from '../ui/picker';
import type { AgentProject, AiChoice, AiModel, AiTool } from './custom-agents-api';

const suggested = (tool: AiTool | undefined) => (tool?.models.find((m) => m.suggested) ?? tool?.models[0])?.id ?? '';

/** The model a model id names: its "Latest" id or one of its versions. */
export function aiModelOf(tool: AiTool | undefined, id: string): AiModel | undefined {
  return tool?.models.find((m) => m.id === id || m.versions.some((v) => v.id === id));
}

/** How a person reads a model id: "Opus 5.6", or "Opus (latest)" for the one that follows each new version. */
export function modelName(tool: AiTool | undefined, id: string): string {
  const model = aiModelOf(tool, id);
  if (!model) return id;
  if (model.id !== id) return model.versions.find((v) => v.id === id)?.name ?? id;
  return model.versions.length ? t('{model} (latest)', { model: model.name }) : model.name;
}

/** How a person reads an effort level. */
export function effortName(effort: string): string {
  const names: Record<string, string> = { low: t('Low'), medium: t('Medium'), high: t('High'), xhigh: t('Extra high'), max: t('Max') };
  return names[effort] ?? effort;
}

/** "Claude Code · Opus 5.6 · High": the tool, model and effort in one line. */
export function choiceText(tools: AiTool[], choice: AiChoice): string {
  const tool = tools.find((x) => x.id === choice.tool);
  return [tool?.name ?? choice.tool, modelName(tool, choice.model), ...(choice.effort ? [effortName(choice.effort)] : [])].join(' · ');
}

/** The effort a model keeps when the model changes: the same one when it has it, else the tool's default. */
function keptEffort(tool: AiTool | undefined, model: string, effort: string | undefined): string | undefined {
  return effort && aiModelOf(tool, model)?.efforts.includes(effort) ? effort : undefined;
}

/** `local`: the office runs on the reader's own computer, so it knows which tools are installed there. */
export function AiChoiceFields({ tools, local, choice, disabled, onChange }: { tools: AiTool[]; local: boolean; choice: AiChoice; disabled?: boolean; onChange: (choice: AiChoice) => void }) {
  const { tool: id, model, effort } = choice;
  const tool = tools.find((x) => x.id === id);
  const efforts = aiModelOf(tool, model)?.efforts ?? [];
  const off = disabled === true;
  const change = (next: AiChoice) => onChange(next.effort ? next : { tool: next.tool, model: next.model });
  return (
    <>
      <div className="grid items-start gap-3.5 sm:grid-cols-3">
        <Field label={t('AI tool')}>
          {({ id: field }) => (
            <Picker
              id={field}
              label={t('AI tool')}
              search={t('Search AI tools')}
              placeholder={id}
              value={id}
              disabled={off}
              options={toolOptions(tools, local)}
              onChange={(v) => (v === id ? undefined : change({ tool: v, model: suggested(tools.find((x) => x.id === v)) }))}
            />
          )}
        </Field>
        <Field label={t('Model')}>
          {({ id: field }) => (
            <Picker
              id={field}
              label={t('Model')}
              placeholder={model}
              value={model}
              disabled={off || !tool?.models.length}
              options={modelOptions(tool)}
              onChange={(m) => change({ tool: id, model: m, effort: keptEffort(tool, m, effort) })}
            />
          )}
        </Field>
        {efforts.length ? (
          <Field label={t('Effort')}>
            {({ id: field }) => (
              <Picker
                id={field}
                label={t('Effort')}
                value={effort ?? ''}
                disabled={off}
                options={[{ value: '', label: t('Default'), note: t('{tool} decides.', { tool: tool?.name ?? id }) }, ...efforts.map((e) => ({ value: e, label: effortName(e) }))]}
                onChange={(e) => change({ tool: id, model, effort: e || undefined })}
              />
            )}
          </Field>
        ) : null}
      </div>
      {tool?.models.some((m) => m.versions.length) ? <p className="m-0 text-[13px] text-muted">{t('A model marked latest moves to each new version by itself; a version you pick stays until you change it.')}</p> : null}
      {tool?.works && !efforts.length && aiModelOf(tool, model) ? (
        <p className="m-0 text-[13px] text-muted">{t('Deir cannot set the effort of {model} on {tool}: the tool chooses it.', { model: modelName(tool, model), tool: tool.name })}</p>
      ) : null}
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

/** The models of a tool. One with versions comes first as the choice that follows each new version, then each version with its id. */
function modelOptions(tool: AiTool | undefined): PickerOption[] {
  const ar = currentLocale() === 'ar';
  return (tool?.models ?? []).flatMap((m): PickerOption[] => {
    const note = ar ? m.note_ar : m.note;
    const tag = m.suggested ? { tag: <Badge>{t('Suggested')}</Badge> } : {};
    if (!m.versions.length) return [{ value: m.id, label: m.name, note, ...tag }];
    return [{ value: m.id, label: modelName(tool, m.id), note, ...tag }, ...m.versions.map((v) => ({ value: v.id, label: v.name, note: v.id }))];
  });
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
