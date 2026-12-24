// The text of an agent file, as the "Add an agent" window reads and writes it: the answers of Step by step made
// into a file, and one line or the instructions of a file changed. The server checks every file; nothing here
// decides whether one is valid. What an agent may do comes from the ticked answers only, never from its instructions.
import { t } from '../../lib/i18n.js';

/** The settings between the --- lines of an agent file, and the rest of it. */
function split(text: string): { head: string; rest: string } {
  const m = /^(\s*---[^\n]*\n[\s\S]*?)(\n---[\s\S]*)$/.exec(text);
  return m ? { head: m[1]!, rest: m[2]! } : { head: '', rest: text };
}

/** The department id an agent file names; "custom" when it names none (one saved before departments were asked for). */
export function departmentOf(text: string): string {
  return /^department:[ \t]*["']?([^"'#\s]+)/m.exec(split(text).head)?.[1] ?? 'custom';
}

/** The agent file with another department; "custom" takes the line out. A text with no settings stays as it is. */
export function withDepartment(text: string, department: string): string {
  const { head, rest } = split(text);
  if (!head) return text;
  const line = department === 'custom' ? '' : `\ndepartment: ${department}`;
  if (/^department:.*$/m.test(head)) return head.replace(/\r?\ndepartment:.*$/m, () => line) + rest;
  return head + line + rest;
}

/** The agent file with another AI tool, model and effort; Claude Code is the tool of a file that names none, the tool's default the effort. */
export function withAiChoice(text: string, tool: string, model: string, effort?: string): string {
  const { head, rest } = split(text);
  if (!head) return text;
  const plain = head.replace(/\r?\n(?:runtime|effort):.*$/gm, '');
  const lines = [...(tool === 'claude-code' ? [] : [`runtime: ${tool}`]), `tier: ${model}`, ...(effort ? [`effort: ${effort}`] : [])].join('\n');
  return (/^tier:.*$/m.test(plain) ? plain.replace(/^tier:.*$/m, () => lines) : `${plain}\n${lines}`) + rest;
}

/** The agent file with other instructions; its settings stay as they are. */
export function withInstructions(text: string, body: string): string {
  const { head } = split(text);
  return head ? `${head}\n---\n${body.trim()}\n` : text;
}

/** An agent file with a new role and name (for a copy of an existing agent). */
export function renameAgentFile(text: string, role: string, name: string): string {
  return text.replace(/^role:.*$/m, () => `role: ${JSON.stringify(role)}`).replace(/^name:.*$/m, () => `name: ${JSON.stringify(name)}`);
}

/** A role id from a display name ("Data Analyst" -> "data-analyst"); empty when it has no English letter or digit. */
export function roleFromName(name: string): string {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return (/^[0-9]/.test(id) || id.length === 1 ? `agent-${id}` : id).slice(0, 40).replace(/-+$/, '');
}

/** The instructions as a person reads them: the words Deir fills in for each project filled in, headings without their marks. */
export function readable(body: string, name: string, company: string): string {
  return body.replace(/^#+[ \t]+/gm, '').replaceAll('{{name}}', name).replaceAll('{{company}}', company).replaceAll('{{project}}', t('the project'));
}

/** What a person lets an agent do. Reading the project is always on. */
export interface May {
  write: boolean;
  web: boolean;
  commands: boolean;
}

export type Kind = 'writes' | 'researches' | 'reviews' | 'numbers' | 'builds' | 'other';

/** What each kind of work starts with: what it may do (the person changes it), and where its skills come from. */
export const KINDS: Record<Kind, { may: May; capabilities: string[] }> = {
  writes: { may: { write: true, web: true, commands: false }, capabilities: ['content-writing'] },
  researches: { may: { write: false, web: true, commands: false }, capabilities: ['research'] },
  reviews: { may: { write: false, web: false, commands: false }, capabilities: [] },
  numbers: { may: { write: true, web: false, commands: false }, capabilities: [] },
  builds: { may: { write: true, web: true, commands: true }, capabilities: ['tdd', 'lean-build'] },
  other: { may: { write: false, web: false, commands: false }, capabilities: [] },
};

const READ = ['Read', 'Grep', 'Glob'];
const WRITE = ['Edit', 'Write'];
const WEB = ['WebFetch', 'WebSearch'];

/** The only tools an agent gets for what it may do. */
export function toolsFor(may: May): string[] {
  return [...READ, ...(may.write ? WRITE : []), ...(may.web ? WEB : []), ...(may.commands ? ['Bash'] : [])];
}

/** What a checked agent file allows, in plain words: what it may do, and what of the usual things it may not. */
export function allowed(a: { tools: string[]; disallowedTools: string[]; permissionMode: string }): { may: string[]; not: string[] } {
  if (a.permissionMode === 'plan') return { may: [t('read files and plan')], not: [t('change anything')] };
  const has = (names: string[]) => names.some((n) => !a.disallowedTools.includes(n) && (!a.tools.length || a.tools.some((x) => x === n || x.startsWith(`${n}(`))));
  const parts: [string, boolean][] = [
    [t('read files'), has(READ)],
    [t('write files'), has([...WRITE, 'MultiEdit', 'NotebookEdit'])],
    [t('search the web'), has(WEB)],
    [t('run commands'), has(['Bash', 'PowerShell'])],
  ];
  const known = [...READ, ...WRITE, ...WEB, 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'];
  const more = a.tools.filter((x) => !known.includes(x.replace(/\(.*$/, '')));
  const may = parts.filter(([, on]) => on).map(([w]) => w);
  if (!a.tools.length) may.push(t('use every other tool'));
  else if (more.length) may.push(t('use {list}', { list: more.join(', ') }));
  return { may, not: parts.filter(([, on]) => !on).map(([w]) => w) };
}

/** The answers of Step by step. */
export interface Draft {
  job: string;
  kind: Kind | '';
  name: string;
  department: string;
  reads: string;
  gives: string;
  never: string;
  may: May;
  tool: string;
  model: string;
  /** Left out: the tool's own default. */
  effort?: string | undefined;
}

/** The answers the instructions are written from: when they change, the instructions may no longer match. */
export function answersKey(d: Draft): string {
  return JSON.stringify([d.job.trim(), d.reads.trim(), d.gives.trim(), d.never.trim(), d.may]);
}

/** Instructions made from the answers without AI. */
export function templateInstructions(d: Draft): string {
  const part = (title: string, text: string) => (text.trim() ? [`## ${title}`, text.trim()] : []);
  return [
    t('You are {{name}}, an agent of {{company}}, working on {{project}}.'),
    ...part(t('Your job'), d.job),
    ...part(t('Read this first'), d.reads),
    ...part(t('What you give back'), d.gives),
    ...part(t('Never do this'), d.never),
    t('When something you need is missing, ask. Never guess.'),
  ].join('\n\n');
}

/** The agent file of the answers and its instructions. `capabilities`: the ones this organization has. */
export function agentFileFromDraft(d: Draft, body: string, capabilities: string[]): string {
  const list = (items: string[]) => `[${items.map((i) => JSON.stringify(i)).join(', ')}]`;
  const caps = d.kind ? KINDS[d.kind].capabilities.filter((c) => capabilities.includes(c)) : [];
  return [
    '---',
    `role: ${JSON.stringify(roleFromName(d.name))}`,
    `name: ${JSON.stringify(d.name.trim())}`,
    `description: ${JSON.stringify(d.job.replace(/\s+/g, ' ').trim().slice(0, 300).trim())}`,
    `department: ${d.department}`,
    ...(d.tool === 'claude-code' ? [] : [`runtime: ${d.tool}`]),
    `tier: ${d.model}`,
    ...(d.effort ? [`effort: ${d.effort}`] : []),
    `tools: ${list(toolsFor(d.may))}`,
    ...(caps.length ? [`capabilities: ${list(caps)}`] : []),
    '---',
    body.trim(),
    '',
  ].join('\n');
}
