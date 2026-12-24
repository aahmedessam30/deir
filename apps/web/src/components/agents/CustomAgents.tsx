// The Team page's Custom agents card: what an agent file is, the custom agents with their
// permissions, and the buttons that add, change and remove one (the window is in AddAgent.tsx). Owners and admins only.
import { useState } from 'react';
import { t, tp } from '../../lib/i18n';
import { toast } from '../../lib/toast';
import type { useApi } from '../../hooks/useApi';
import { departmentName } from '../../lib/department-name';
import { modelLabel, toolName } from '../../lib/labels';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardHeader } from '../ui/card';
import { ConfirmDialog } from '../ui/dialog';
import { FormMessage } from '../ui/input';
import { ErrorState, LoadingState } from '../work/ui';
import type { AgentStart } from './AddAgent';
import { agentsApi, type CustomAgent, type CustomAgentsData } from './custom-agents-api';

/** The fields of an agent file, in the order the format lists them. */
function fieldRows(): [string, string][] {
  return [
    ['role', t('Required. A lowercase id (letters, digits, dashes) that no other agent uses.')],
    ['name', t('Required. The name you and the agents call it by.')],
    ['description', t('Required. One line: what it does.')],
    ['department', t('Required. The id of a department of this organization.')],
    ['runtime', t('Optional. The AI tool it runs on: claude-code (default).')],
    ['tier', t('Optional. The model: fable, opus, sonnet (default) or haiku follow each new version; a model id such as claude-opus-5-6 stays on that version.')],
    ['effort', t('Optional. low, medium, high, xhigh or max, as the model allows. Left out: the tool decides.')],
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
                      <Badge>
                        <bdi>{[toolName(a.runtime), modelLabel(a.tier), ...(a.effort ? [a.effort] : [])].join(' · ')}</bdi>
                      </Badge>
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
