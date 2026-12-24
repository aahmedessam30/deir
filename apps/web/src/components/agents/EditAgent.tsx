// "Edit" of a built-in agent on the Team page: the AI tool, model and effort it runs on in this organization, and the way
// back to Deir's own choice. A custom agent opens in AddAgent.tsx instead, where its whole file can change.
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { t } from '../../lib/i18n';
import { roleLabel } from '../../lib/labels';
import { toast } from '../../lib/toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { FormMessage } from '../ui/input';
import { AgentIcon } from './AgentCard';
import { AiChoiceFields, choiceText, ProjectsNote, reopenText } from './AiChoice';
import { agentsApi, type AiChoice, type CustomAgentsData, type ExistingAgent } from './custom-agents-api';

export function EditAgentDialog({ org, agent, colour, data, onClose, onSaved }: { org: string; agent: ExistingAgent; colour: string; data: CustomAgentsData; onClose: () => void; onSaved: () => void }) {
  const now: AiChoice = { tool: agent.runtime, model: agent.tier, ...(agent.effort ? { effort: agent.effort } : {}) };
  // Deir's own choice of a built-in agent never sets an effort.
  const deir: AiChoice = agent.deir_choice ? { tool: agent.deir_choice.runtime, model: agent.deir_choice.tier } : now;
  const [choice, setChoice] = useState(now);
  /** Deir decides, or the person does. */
  const [own, setOwn] = useState(agent.deir_choice !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = own !== (agent.deir_choice !== null) || (own && (choice.tool !== now.tool || choice.model !== now.model || choice.effort !== now.effort));
  const deirText = choiceText(data.ai.tools, deir);

  async function save() {
    setBusy(true);
    setError('');
    try {
      await agentsApi.setAi(org, agent.role, own ? choice : null);
      toast({ kind: 'success', text: [t('{name} is saved.', { name: agent.name }), reopenText(agent.role, data.projects)].filter(Boolean).join(' ') });
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={t('Edit the agent')}
      sub={t('Choose the AI tool, model and effort it runs on in this organization.')}
      footer={
        <>
          <Button className="me-auto" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || !changed}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <AgentIcon role={agent.role} colour={colour} size={48} />
          <div className="flex min-w-0 flex-auto flex-col">
            <span className="text-base font-semibold leading-6 text-ink">{agent.name}</span>
            <span className="text-[13px] text-muted">{roleLabel(agent.role)}</span>
          </div>
        </div>
        <AiChoiceFields
          // The chief of staff leads the others from Claude Code: no other tool can do that.
          tools={agent.role === 'chief-of-staff' ? data.ai.tools.filter((x) => !x.works || x.id === 'claude-code') : data.ai.tools}
          local={data.ai.can_write}
          choice={choice}
          disabled={busy}
          onChange={(c) => {
            setChoice(c);
            setOwn(true);
          }}
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
          <span className="min-w-0 flex-auto">
            {own ? t('Your choice. Updates of Deir keep it. Deir’s default is {choice}.', { choice: deirText }) : t('Deir’s default. An update of Deir may change it.')}
          </span>
          {own ? (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                setChoice(deir);
                setOwn(false);
              }}
            >
              {t('Use Deir’s default')}
            </Button>
          ) : null}
        </div>
        {agent.role === 'chief-of-staff' ? <p className="m-0 text-[13px] text-muted">{t('A session you open yourself keeps the model you pick in it. This choice is for when {name} runs as an agent.', { name: agent.name })}</p> : null}
        <ProjectsNote role={agent.role} projects={data.projects} />
        {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      </div>
    </Dialog>
  );
}
