// The agent file of a custom agent: YAML frontmatter between --- lines, then the agent's instructions in
// Markdown. Close to a Claude Code subagent file, with Deir's fields (role, department, capabilities). Custom
// agents live in the scope's agents/ folder (DEIR_HOME/companies/<org>/agents/<role>.md, or
// DEIR_HOME/workspace/agents/ for standalone projects) and are rendered by "deir sync" like built-in ones.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { agentTool, toolRefuses } from './agent-tools.js';
import { aiModelOf, aiTools, type AiChoice } from './ai-tools.js';
import type { RuntimeId } from './types.js';

/** Lowercase, file-safe form of an agent name ("Ptah" -> "ptah"). */
export function agentSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent';
}

/** Frontmatter keys an agent file may have. Any other key is an error, so a typo never passes silently. */
export const AGENT_FILE_KEYS = [
  'role', 'name', 'description', 'department', 'runtime', 'tier', 'effort', 'tools', 'disallowed_tools', 'permission_mode', 'capabilities', 'start_skills', 'stack_layers', 'writes', 'enabled',
] as const;

/**
 * Permission modes a custom agent may ask for. "default" asks the human as usual; "plan" only reads and
 * plans. Modes that skip questions (acceptEdits, bypassPermissions, dontAsk) are refused.
 */
export const PERMISSION_MODES = ['default', 'plan'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** The tools the guided form offers (any Claude Code tool name is accepted in a file). */
export const COMMON_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'WebFetch', 'WebSearch'] as const;

/** Where a custom agent saved before departments were asked for shows; a file saved now must name a department. */
export const CUSTOM_DEPARTMENT = 'custom';

/** Largest agent file accepted, in bytes. */
export const AGENT_FILE_MAX_BYTES = 32 * 1024;

/** The AI tool of an agent file that names none. */
const DEFAULT_RUNTIME: RuntimeId = 'claude-code';
const ID = /^[a-z][a-z0-9-]{1,39}$/;
// A tool name, optionally with a rule in brackets: Read, WebFetch, Bash(git status:*), mcp__server__tool.
const TOOL = /^[A-Za-z][\w.-]{0,79}(?:\([^()\n]{1,200}\))?$/;
const FILE_NAME = /^[\w][\w.-]{0,79}$/;

/** A parsed, valid agent file. */
export interface AgentFile {
  role: string;
  name: string;
  description: string;
  department: string;
  /** The AI tool it runs on. */
  runtime: RuntimeId;
  /** One of that tool's models: its id follows the newest version, a version's id pins that one. */
  tier: string;
  /** One of the model's effort levels; left out: the tool's own default. */
  effort?: string;
  tools: string[];
  disallowedTools: string[];
  permissionMode: PermissionMode;
  capabilities: string[];
  /** The skills it starts with, in order; none: one per capability in turn. */
  startSkills?: string[];
  stackLayers: string[];
  writes: string[];
  enabled: boolean;
  body: string;
}

/** One problem of an agent file: the field it is about ("file" for the whole file) and what is wrong. */
export interface AgentFileProblem {
  field: string;
  message: string;
}

/** What the checks compare against: the scope's departments, capabilities, and the names already taken. */
export interface AgentFileRules {
  departments?: readonly string[];
  /** The file must name one of the departments (when it is saved; one on disk may name none). */
  needDepartment?: boolean;
  capabilities?: readonly string[];
  /** Role ids already used (built-in roles and other custom agents). */
  takenRoles?: readonly string[];
  /** Agent file names already used (the slug of each agent's name). */
  takenSlugs?: readonly string[];
}

/** Thrown with every problem of an agent file. */
export class AgentFileError extends Error {
  constructor(readonly problems: AgentFileProblem[]) {
    super(problems.map((p) => (p.field === 'file' ? p.message : `${p.field}: ${p.message}`)).join('; '));
    this.name = 'AgentFileError';
  }
}

/** The explanation of the format, for "deir agent format" and the docs. */
export const AGENT_FILE_FORMAT = `An agent file is Markdown with YAML frontmatter between two --- lines:

---
role: data-analyst            # required. Lowercase id: letters, digits, dashes (2-40). Not a built-in role.
name: Willow                  # required. The display name; the file is .claude/agents/willow.md.
description: "Reads the product data and writes a short analysis with charts."   # required, one line.
department: product           # required. The id of a department of the organization.
runtime: claude-code          # optional. The AI tool it runs on: claude-code (default) | codex.
tier: sonnet                  # optional. The model of that tool (default sonnet). On Claude Code: fable | opus | sonnet |
                              #   haiku, which follow each new version, or one version: claude-opus-5-6, claude-opus-5-5,
                              #   claude-fable-5-2, claude-sonnet-5-6, claude-haiku-5-5.
effort: high                  # optional. low | medium | high | xhigh | max, as the model allows. Left out: the tool's default.
tools: [Read, Grep, Glob, Write]   # optional. The only tools it may use. Empty: every tool.
disallowed_tools: [WebFetch]  # optional. Tools it may never use.
permission_mode: default      # optional. default (asks you as usual) | plan (reads and plans only).
capabilities: [research]      # optional. Skills come from these, as for built-in agents.
start_skills: [write-spec]    # optional. The skills it starts with, at most three. Left out: one per capability.
stack_layers: [all]           # optional. Layers it works on (all, backend, frontend, mobile...).
writes: [analysis.md]         # optional. The files it writes in a feature folder.
enabled: true                 # optional. false keeps the file but renders nothing.
---
You are {{name}}, the data analyst at {{company}}, working on {{project}}.
Say what this agent does, what it reads and what it writes.

The body is required. {{name}}, {{company}} and {{project}} are filled in when Deir renders the agent.
Deir's guard applies to every agent: it cannot push to protected branches, approve, read secrets,
or change its own or another agent's file.`;

function list(meta: Record<string, unknown>, key: string, problems: AgentFileProblem[], pattern: RegExp, what: string): string[] {
  const v = meta[key];
  if (v === undefined || v === null) return [];
  const items = typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : Array.isArray(v) ? v : null;
  if (!items) {
    problems.push({ field: key, message: `must be a list, for example [${what}]` });
    return [];
  }
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string' || !pattern.test(item.trim())) problems.push({ field: key, message: `"${String(item)}" is not a valid entry` });
    else if (!out.includes(item.trim())) out.push(item.trim());
  }
  if (out.length > 40) problems.push({ field: key, message: 'has more than 40 entries' });
  return out;
}

function text(meta: Record<string, unknown>, key: string, problems: AgentFileProblem[], opts: { required?: boolean; max: number }): string {
  const v = meta[key];
  if (v === undefined || v === null || v === '') {
    if (opts.required) problems.push({ field: key, message: 'is required' });
    return '';
  }
  if (typeof v !== 'string' && typeof v !== 'number') {
    problems.push({ field: key, message: 'must be text' });
    return '';
  }
  const s = String(v).trim();
  if (/[\r\n]/.test(s)) problems.push({ field: key, message: 'must be one line' });
  if (s.length > opts.max) problems.push({ field: key, message: `is longer than ${opts.max} characters` });
  return s;
}

/**
 * Parse and check an agent file. Returns the agent, or every problem found (never both). `rules` adds the
 * checks that need the scope: a known department and capabilities, and a role and name nobody uses yet.
 */
export function parseAgentFile(raw: string, rules: AgentFileRules = {}): { agent: AgentFile; problems: [] } | { agent: null; problems: AgentFileProblem[] } {
  const problems: AgentFileProblem[] = [];
  if (Buffer.byteLength(raw, 'utf8') > AGENT_FILE_MAX_BYTES) return { agent: null, problems: [{ field: 'file', message: `the file is larger than ${AGENT_FILE_MAX_BYTES / 1024} KB` }] };
  const src = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const m = src.match(/^\s*---\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/);
  if (!m) return { agent: null, problems: [{ field: 'file', message: 'the file must start with frontmatter between two --- lines' }] };
  let parsed: unknown;
  try {
    parsed = YAML.parse(m[1] ?? '');
  } catch (e) {
    return { agent: null, problems: [{ field: 'file', message: `the frontmatter is not valid YAML: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}` }] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { agent: null, problems: [{ field: 'file', message: 'the frontmatter must be key: value lines' }] };
  const meta = parsed as Record<string, unknown>;
  for (const key of Object.keys(meta)) {
    if (!(AGENT_FILE_KEYS as readonly string[]).includes(key)) problems.push({ field: key, message: `unknown field (fields: ${AGENT_FILE_KEYS.join(', ')})` });
  }

  const role = text(meta, 'role', problems, { required: true, max: 40 });
  if (role && !ID.test(role)) problems.push({ field: 'role', message: 'must be lowercase letters, digits and dashes, starting with a letter (2-40)' });
  else if (role && rules.takenRoles?.includes(role)) problems.push({ field: 'role', message: `"${role}" is already an agent of this organization` });

  const name = text(meta, 'name', problems, { required: true, max: 40 });
  if (name && !/[A-Za-z0-9]/.test(name)) problems.push({ field: 'name', message: 'must have at least one letter or digit (A-Z, 0-9)' });
  else if (name && rules.takenSlugs?.includes(agentSlug(name))) problems.push({ field: 'name', message: `an agent named "${name}" already exists (file ${agentSlug(name)}.md)` });

  const description = text(meta, 'description', problems, { required: true, max: 300 });

  const department = text(meta, 'department', problems, { max: 40 }) || CUSTOM_DEPARTMENT;
  if (rules.needDepartment && department === CUSTOM_DEPARTMENT) problems.push({ field: 'department', message: `is required (departments: ${(rules.departments ?? []).join(', ')})` });
  else if (!ID.test(department)) problems.push({ field: 'department', message: 'must be a department id (lowercase letters, digits and dashes)' });
  else if (rules.departments && department !== CUSTOM_DEPARTMENT && !rules.departments.includes(department)) {
    problems.push({ field: 'department', message: `no department "${department}" (departments: ${rules.departments.join(', ')})` });
  }

  const works = aiTools(null).filter((t) => t.works);
  const runtime = text(meta, 'runtime', problems, { max: 40 }) || DEFAULT_RUNTIME;
  const aiTool = works.find((t) => t.id === runtime);
  if (!aiTool) problems.push({ field: 'runtime', message: `must be a tool Deir runs agents on (${works.map((t) => t.id).join(', ')})` });
  const models = aiTool?.models ?? [];
  const tier = text(meta, 'tier', problems, { max: 60 }) || ((models.find((m) => m.suggested) ?? models[0])?.id ?? '');
  const model = aiModelOf(aiTool, tier);
  if (aiTool && !model) {
    const versions = models.flatMap((m) => m.versions.map((v) => v.id));
    problems.push({ field: 'tier', message: `must be one of ${models.map((m) => m.id).join(', ')}${versions.length ? ` (each follows its newest version), or a version: ${versions.join(', ')}` : ''}` });
  }
  const effort = text(meta, 'effort', problems, { max: 20 });
  if (effort && model && !model.efforts.includes(effort)) {
    problems.push({ field: 'effort', message: model.efforts.length ? `must be one of ${model.efforts.join(', ')} for ${model.name}` : `${aiTool?.name ?? runtime} takes no effort for ${model.name}: leave it out` });
  }

  const modeText = text(meta, 'permission_mode', problems, { max: 20 }) || 'default';
  if (!(PERMISSION_MODES as readonly string[]).includes(modeText)) {
    problems.push({ field: 'permission_mode', message: `must be ${PERMISSION_MODES.join(' or ')} (modes that skip your questions are not allowed)` });
  }

  const tools = list(meta, 'tools', problems, TOOL, 'Read, Grep, Glob');
  const disallowedTools = list(meta, 'disallowed_tools', problems, TOOL, 'WebFetch');
  for (const t of tools) if (disallowedTools.includes(t)) problems.push({ field: 'disallowed_tools', message: `"${t}" is in tools and disallowed_tools` });
  const starts = agentTool(runtime);
  const refused = starts && toolRefuses(starts, { role, tools, disallowedTools });
  if (refused) problems.push({ field: 'runtime', message: refused });
  const capabilities = list(meta, 'capabilities', problems, ID, 'research');
  if (rules.capabilities) {
    for (const c of capabilities) if (!rules.capabilities.includes(c)) problems.push({ field: 'capabilities', message: `no capability "${c}" (see "deir cap list")` });
  }
  const startSkills = list(meta, 'start_skills', problems, /^[A-Za-z0-9][\w.-]{0,79}$/, 'write-spec');
  const stackLayers = list(meta, 'stack_layers', problems, /^[a-z][a-z0-9-]{0,39}$/, 'all');
  const writes = list(meta, 'writes', problems, FILE_NAME, 'analysis.md');
  for (const w of writes) if (w.startsWith('.') || w.includes('..')) problems.push({ field: 'writes', message: `"${w}" must be a plain file name` });

  let enabled = true;
  if (meta.enabled !== undefined && meta.enabled !== null) {
    if (typeof meta.enabled !== 'boolean') problems.push({ field: 'enabled', message: 'must be true or false' });
    else enabled = meta.enabled;
  }

  const body = (m[2] ?? '').trim();
  if (!body) problems.push({ field: 'body', message: 'the instructions under the frontmatter are required' });

  if (problems.length) return { agent: null, problems };
  return {
    agent: {
      role, name, description, department, runtime: runtime as RuntimeId, tier, ...(effort ? { effort } : {}), tools, disallowedTools, permissionMode: modeText as PermissionMode, capabilities,
      ...(startSkills.length ? { startSkills } : {}),
      stackLayers: stackLayers.length ? stackLayers : ['all'], writes, enabled, body,
    },
    problems: [],
  };
}

/** Parse an agent file, throwing AgentFileError with every problem. */
export function readAgentFile(raw: string, rules: AgentFileRules = {}): AgentFile {
  const r = parseAgentFile(raw, rules);
  if (!r.agent) throw new AgentFileError(r.problems);
  return r.agent;
}

/** The text of an agent file (frontmatter in AGENT_FILE_KEYS order, defaults left out, then the body). */
export function agentFileText(a: AgentFile): string {
  const meta: Record<string, unknown> = { role: a.role, name: a.name, description: a.description };
  if (a.department !== CUSTOM_DEPARTMENT) meta.department = a.department;
  if (a.runtime !== DEFAULT_RUNTIME) meta.runtime = a.runtime;
  meta.tier = a.tier;
  if (a.effort) meta.effort = a.effort;
  if (a.tools.length) meta.tools = a.tools;
  if (a.disallowedTools.length) meta.disallowed_tools = a.disallowedTools;
  if (a.permissionMode !== 'default') meta.permission_mode = a.permissionMode;
  if (a.capabilities.length) meta.capabilities = a.capabilities;
  if (a.startSkills?.length) meta.start_skills = a.startSkills;
  if (a.stackLayers.length && !(a.stackLayers.length === 1 && a.stackLayers[0] === 'all')) meta.stack_layers = a.stackLayers;
  if (a.writes.length) meta.writes = a.writes;
  if (!a.enabled) meta.enabled = false;
  const doc = new YAML.Document(meta);
  for (const key of ['tools', 'disallowed_tools', 'capabilities', 'start_skills', 'stack_layers', 'writes']) {
    const node = doc.get(key, true);
    if (YAML.isSeq(node)) node.flow = true;
  }
  return `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${a.body.trim()}\n`;
}

/** An agent file's text with the agent switched on or off; everything else stays as it is written. */
export function withEnabled(text: string, on: boolean): string {
  const end = text.indexOf('\n---', 3);
  const head = text.slice(0, end).replace(/^enabled:.*\n?/m, '').trimEnd();
  return `${head}${on ? '' : '\nenabled: false'}${text.slice(end)}`;
}

/** An agent file's text with another tool, model and effort; everything else stays as it is written. */
export function withAiChoice(text: string, choice: AiChoice): string {
  const end = text.indexOf('\n---', 3);
  const head = text.slice(0, end).replace(/^(?:runtime|effort):.*\n?/gm, '').trimEnd();
  const lines = `${choice.tool === DEFAULT_RUNTIME ? '' : `runtime: ${choice.tool}\n`}tier: ${choice.model}${choice.effort ? `\neffort: ${choice.effort}` : ''}`;
  return (/^tier:/m.test(head) ? head.replace(/^tier:.*$/m, () => lines) : `${head}\n${lines}`) + text.slice(end);
}

/** The agents/ folder of a scope folder (an organization's, or the workspace's). */
export function customAgentsDir(scopeDir: string): string {
  return path.join(scopeDir, 'agents');
}

/** A custom agent file on disk that could not be used, and why. */
export interface CustomAgentProblem {
  file: string;
  problems: AgentFileProblem[];
}

/**
 * Read the custom agent files of a scope folder, in file name order. A file that does not pass the checks
 * is left out and reported, so one broken file never stops the others or the built-in roster.
 */
export function loadCustomAgentFiles(scopeDir: string, rules: AgentFileRules): { agents: AgentFile[]; problems: CustomAgentProblem[] } {
  const dir = customAgentsDir(scopeDir);
  const agents: AgentFile[] = [];
  const problems: CustomAgentProblem[] = [];
  if (!fs.existsSync(dir)) return { agents, problems };
  const roles = [...(rules.takenRoles ?? [])];
  const slugs = [...(rules.takenSlugs ?? [])];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort()) {
    const r = parseAgentFile(fs.readFileSync(path.join(dir, f), 'utf8'), { ...rules, takenRoles: roles, takenSlugs: slugs });
    if (!r.agent) {
      problems.push({ file: f, problems: r.problems });
      continue;
    }
    if (`${r.agent.role}.md` !== f) {
      problems.push({ file: f, problems: [{ field: 'role', message: `the file of role "${r.agent.role}" must be named ${r.agent.role}.md` }] });
      continue;
    }
    roles.push(r.agent.role);
    slugs.push(agentSlug(r.agent.name));
    agents.push(r.agent);
  }
  return { agents, problems };
}
