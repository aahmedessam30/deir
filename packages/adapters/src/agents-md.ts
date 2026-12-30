// Adapters for runtimes that read AGENTS.md and Agent Skills folders (.agents/skills): Codex, and a
// generic one for Cursor, OpenCode, Gemini CLI and any other tool that follows those conventions.
import { agentInstructions, agentsMdSection, featureFlowSkill, handoffSkill, shippedSkillFiles } from './content.js';
import { GENERATED_MARK, type Adapter, type FileWrite, type RenderContext } from './types.js';

function agentSkill(ctx: RenderContext, index: number): FileWrite {
  const agent = ctx.agents[index];
  if (!agent) throw new Error('agent index out of range');
  const content = `---\nname: deir-agent-${agent.slug}\ndescription: ${JSON.stringify(`Act as ${agent.name}, ${agent.role} at ${ctx.company.name}. ${agent.description}`)}\n---\n\n${GENERATED_MARK}\n\n${agentInstructions(agent, ctx)}\n`;
  return { path: `.agents/skills/deir-agent-${agent.slug}/SKILL.md`, content, mode: 'replace' };
}

/** Files every AGENTS.md runtime shares: the AGENTS.md section and the skills. */
function sharedFiles(ctx: RenderContext): FileWrite[] {
  const files: FileWrite[] = [{ path: 'AGENTS.md', content: agentsMdSection(ctx), mode: 'section', sectionId: 'deir' }];
  files.push({ path: '.agents/skills/deir-feature-flow/SKILL.md', content: featureFlowSkill(ctx, GENERATED_MARK), mode: 'replace' });
  ctx.agents.forEach((agent, i) => {
    files.push(agentSkill(ctx, i));
    files.push({ path: `.agents/skills/deir-handoff-${agent.slug}/SKILL.md`, content: handoffSkill(agent, ctx, GENERATED_MARK), mode: 'replace' });
  });
  files.push(...shippedSkillFiles(ctx, '.agents/skills'));
  return files;
}

/** Generic adapter: AGENTS.md + .agents/skills, for any tool that reads them. */
export const genericAdapter: Adapter = {
  id: 'generic',
  render: sharedFiles,
};

/** Codex adapter: the shared files plus a Codex section naming the agents that run on Codex. */
export const codexAdapter: Adapter = {
  id: 'codex',
  render(ctx: RenderContext): FileWrite[] {
    const onCodex = ctx.agents.filter((a) => a.runtime === 'codex');
    const lines = [
      '## Deir on Codex',
      '',
      'Codex has no Deir hooks: run `' + ctx.deirCommand + ' gate --feature <slug>` yourself before you say a feature is done, and record every handoff with `' + ctx.deirCommand + ' handoff`.',
      'The human approves gates in the Claude Code conversation or on the Deir dashboard; never record a decision.',
    ];
    if (onCodex.length) {
      lines.push('', 'Agents whose primary runtime is Codex (use their deir-agent-<name> skill):');
      for (const a of onCodex) lines.push(`- ${a.name} (${a.role}): ${a.description}`);
    }
    return [...sharedFiles(ctx), { path: 'AGENTS.md', content: lines.join('\n'), mode: 'section', sectionId: 'deir-codex' }];
  },
};
