// Claude Code adapter (first-class): subagents in .claude/agents, skills in .claude/skills, the /feature
// command, and hooks for PreToolUse, PostToolUse, UserPromptSubmit, SessionStart, SubagentStart,
// SubagentStop and Stop.
import { agentTool, aiModelOf, aiTools, type AgentDef } from '@deir/core';
import { agentInstructions, featureFlowSkill, handoffSkill, preloadSkills, shippedSkillFiles } from './content.js';
import { GENERATED_MARK, type Adapter, type FileWrite, type HookMatcherGroup, type HookSettings, type RenderContext } from './types.js';

/** Hook events and the CLI subcommand each one runs. */
export const CLAUDE_HOOK_EVENTS: Record<string, { command: string; matcher?: string; timeout: number }> = {
  PreToolUse: { command: 'pre-tool-use', matcher: '*', timeout: 30 },
  PostToolUse: { command: 'post-tool-use', matcher: 'Read|Edit|Write|MultiEdit|NotebookEdit', timeout: 30 },
  UserPromptSubmit: { command: 'user-prompt-submit', timeout: 30 },
  SessionStart: { command: 'session-start', timeout: 30 },
  SubagentStart: { command: 'subagent-start', timeout: 30 },
  SubagentStop: { command: 'subagent-stop', timeout: 60 },
  Stop: { command: 'stop', timeout: 60 },
};

/**
 * The model and effort lines of a subagent. "model" takes an alias, which follows each new version, or a full model
 * id; "effort" a level the model has (https://code.claude.com/docs/en/sub-agents). Anything else falls back to Sonnet
 * and no effort line, so a file Claude Code reads never names a model it lacks.
 */
function modelLines(agent: AgentDef): string[] {
  const model = aiModelOf(aiTools(null).find((t) => t.id === 'claude-code'), agent.tier);
  if (!model) return ['model: sonnet'];
  return [`model: ${agent.tier}`, ...(agent.effort && model.efforts.includes(agent.effort) ? [`effort: ${agent.effort}`] : [])];
}

/** The subagent file of one agent. */
export function agentFile(ctx: RenderContext, agent: AgentDef): FileWrite {
  const lines = ['---', `name: ${agent.slug}`, `description: ${JSON.stringify(`${agent.name}, ${agent.role} at ${ctx.company.name}. ${agent.description}`)}`];
  // No tools line means every tool, Skill included. A tools line gets Skill, so the agent can run its skills.
  if (agent.tools.length) lines.push(`tools: ${[...agent.tools, ...(agent.tools.includes('Skill') ? [] : ['Skill'])].join(', ')}`);
  // A custom agent's own limits, from its agent file: tools it may never use, and plan mode (read and plan only).
  if (agent.disallowedTools?.length) lines.push(`disallowedTools: ${agent.disallowedTools.join(', ')}`);
  if (agent.permissionMode && agent.permissionMode !== 'default') lines.push(`permissionMode: ${agent.permissionMode}`);
  const skills = preloadSkills(agent, ctx);
  if (skills.length) lines.push('skills:', ...skills.map((s) => `  - ${s}`));
  lines.push(...modelLines(agent), '---', '', GENERATED_MARK, '', agentInstructions(agent, ctx), '');
  return { path: `.claude/agents/${agent.slug}.md`, content: lines.join('\n'), mode: 'replace' };
}

const FEATURE_COMMAND = `---
description: Start a Deir feature and run it through the company's pipeline
argument-hint: "<title>"
---
${GENERATED_MARK}

Use the deir-feature-flow skill to run this feature from brief to the human's merge: $ARGUMENTS
`;

export const claudeCodeAdapter: Adapter = {
  id: 'claude-code',

  render(ctx: RenderContext): FileWrite[] {
    // An agent that Deir starts on another tool has no subagent here: its work is never done on Claude unasked.
    const agents = ctx.agents.filter((a) => !agentTool(a.runtime));
    const files: FileWrite[] = agents.map((a) => agentFile(ctx, a));
    files.push({ path: '.claude/skills/deir-feature-flow/SKILL.md', content: featureFlowSkill(ctx, GENERATED_MARK), mode: 'replace' });
    for (const agent of agents) {
      files.push({ path: `.claude/skills/deir-handoff-${agent.slug}/SKILL.md`, content: handoffSkill(agent, ctx, GENERATED_MARK), mode: 'replace' });
    }
    files.push(...shippedSkillFiles(ctx, '.claude/skills'));
    files.push({ path: '.claude/commands/feature.md', content: FEATURE_COMMAND, mode: 'replace' });
    return files;
  },

  hookSettings(ctx: RenderContext): HookSettings {
    const hooks: Record<string, HookMatcherGroup[]> = {};
    for (const [event, spec] of Object.entries(CLAUDE_HOOK_EVENTS)) {
      const group: HookMatcherGroup = {
        ...(spec.matcher ? { matcher: spec.matcher } : {}),
        hooks: [{ type: 'command', command: ctx.cli.command, args: [...ctx.cli.args, 'hook', spec.command], timeout: spec.timeout }],
      };
      hooks[event] = [group];
    }
    return { hooks };
  },
};
