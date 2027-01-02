// Who draws: while the design of an item is open, only the UI designer writes pages and the design's files, in any
// folder and through the shell too; the critic alone writes the review; the lead loads no design skill, and sends the
// human nothing the critic did not accept. The PreToolUse hook asks here before each call. A script can hide a page
// well enough to pass: the gate then still wants the designer's files and the critic's look at them.
import path from 'node:path';
import { classifyRequest } from './classify.js';
import { DESIGN_KINDS, designKind, designSurface, hasExamples, hasPhotos, isNewWebsite } from './design-files.js';
import { designPending, designRequired, isUiFile, loadDesignRules } from './design-gate.js';
import { askAboutLooks, beginLook, designFilesIn, endLook, firstScreen, firstScreensLeft, isJudged, lookProblem, looksUsedUp, noteFirstScreen, noteOpened } from './design-look.js';
import { typeWaits } from './design-type.js';
import { loadFeature } from './features.js';
import { projectPaths } from './paths.js';
import { isUiBuilder } from './pipelines.js';
import { agentSkills, preloadSource } from './preload.js';
import type { ProjectContext } from './project.js';
import { roleForAgentType } from './session-names.js';
import { worktreeFor } from './sessions.js';
import { loadSkillOrder } from './skill-order.js';
import type { AgentDef, FeatureStatus } from './types.js';
import { asArray, asRecord, asString, isRecord } from './util/coerce.js';
import { readText } from './util/fs.js';

/** A tool call an agent is about to make. */
export interface DesignCall {
  tool: string;
  input: Record<string, unknown>;
  role: string;
  /** The subagent's id. */
  agent?: string;
  cwd: string;
  /** The item the session works on. */
  slug?: string;
}

const SHELLS = ['Bash', 'PowerShell'];
/** Tools that show the human nothing: files, shells, other agents, lists. */
const INSIDE = new Set([...SHELLS, 'Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'LS', 'Agent', 'Task', 'SendMessage', 'Workflow', 'Skill', 'ToolSearch', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'AskUserQuestion']);

const staffed = (ctx: ProjectContext, role: string): AgentDef | undefined => ctx.company.departments.flatMap((d) => d.agents).find((a) => a.role === role && a.enabled);
const who = (a: AgentDef) => `${a.name} (${a.slug})`;

/** The skills that draw: the designer's own, and the ones the catalog has for design. */
function designSkills(ctx: ProjectContext, designer: AgentDef): Set<string> {
  const order = loadSkillOrder(ctx.company.template);
  const role = order.roles[designer.role];
  const src = preloadSource(ctx);
  const plan = agentSkills(designer, src, { pending: true });
  const catalog = ctx.company.departments.flatMap((d) => d.agents).filter((a) => a.capabilities[0] === designer.capabilities[0]).flatMap((a) => order.roles[a.role]?.start ?? []);
  return new Set([
    ...[...(role?.start ?? []), ...catalog].flatMap((s) => s.skill ?? []),
    ...(role?.on_call ?? []),
    ...[...plan.start, ...plan.on_call].filter((s) => s.capability === designer.capabilities[0]).map((s) => s.name),
  ]);
}

/** A name without its plugin: "design:impeccable" is impeccable. */
const bareName = (skill: string) => skill.split(':').pop()!.trim().replace(/^\//, '').toLowerCase();

const isDocument = (file: string) => /\.(md|mdx|markdown|txt|rst|log)$/i.test(file);
const isTest = (file: string) => /\.(test|spec)\.[a-z]+$/i.test(file);

/** Text that is a page, or a good part of one. */
export function looksLikePage(text: string): boolean {
  return /<(!doctype html|html|body|head|style)\b/i.test(text) || (text.match(/<(section|div|header|main|nav|footer|article|aside|h[1-3]|button|img|svg|ul|form)\b[^>]*>/gi) ?? []).length >= 3;
}

const unquote = (s: string) => s.replace(/^(["'])(.*)\1$/s, '$2');
/** A script that writes a file. */
const WRITES = /\bwriteFile(Sync)?\b|\bcreateWriteStream\b|\bwrite_text\b|\bopen\s*\([^)]*,\s*(mode\s*=\s*)?["'][wax]|\bWriteAll(Text|Lines)\b|\bfile_put_contents\b|\bFile\.write\b|\bBun\.write\b/;

/** The files a shell command writes, as far as its text says; `pictures`: the folders "deir shot" puts pictures in. */
export function shellTargets(command: string): { files: string[]; pictures: string[] } {
  const files: string[] = [];
  const pictures: string[] = [];
  // What a heredoc or a here-string holds is content, not commands.
  const shell = command.replace(/<<-?\s*(["']?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\s|\)|$)/g, '$3').replace(/@(["'])\r?\n[\s\S]*?\n\1@/g, "''");
  for (const m of shell.matchAll(/(?:^|[^<=-])>{1,2}\s*("[^"]+"|'[^']+'|[^\s"';|&<>()]+)/g)) files.push(unquote(m[1]!));
  for (const part of shell.split(/&&|\|\||[;|\n]/)) {
    const words = (part.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []).map(unquote);
    const at = words.findIndex((w) => /^(tee|cp|mv|copy|move|rsync|copy-item|move-item|set-content|add-content|out-file|new-item|sed|perl|shot)$/i.test(w));
    if (at < 0) continue;
    const verb = words[at]!.toLowerCase();
    const rest = words.slice(at + 1);
    const option = (re: RegExp) => rest[rest.findIndex((w) => re.test(w)) + 1];
    const named = rest.some((w) => /^-(path|filepath|literalpath|destination)$/i.test(w)) ? option(/^-(filepath|literalpath|path)$/i) : undefined;
    const plain = rest.filter((w) => !w.startsWith('-'));
    if (verb === 'shot') {
      const out = rest.find((w) => w.startsWith('--out='))?.slice(6) ?? (rest.includes('--out') ? option(/^--out$/) : undefined);
      pictures.push(...(out ? [out] : plain.filter((w) => !/^https?:/.test(w)).slice(0, 1).map((f) => path.posix.dirname(f.replace(/\\/g, '/')))));
    } else if (verb === 'tee') files.push(...plain);
    else if (verb === 'sed' || verb === 'perl') {
      if (rest.some((w) => /^-\w*i|^--in-place/.test(w))) files.push(...plain);
    } else if (/^(set-content|add-content|out-file|new-item)$/.test(verb)) files.push(named ?? plain[0] ?? '');
    else {
      const to = rest.some((w) => /^-destination$/i.test(w)) ? option(/^-destination$/i) : plain.at(-1);
      // Into a folder, a file keeps its name.
      if (to) files.push(to, ...(path.extname(to) ? [] : plain.filter((w) => w !== to).map((f) => `${to.replace(/[\\/]+$/, '')}/${f.split(/[\\/]/).pop()}`)));
    }
  }
  if (WRITES.test(command)) for (const m of command.matchAll(/["'`]([^"'`\n]+\.\w+)["'`]/g)) if (isUiFile(path.posix.basename(m[1]!))) files.push(m[1]!);
  return { files: files.filter(Boolean), pictures };
}

/** What a call writes that matters to a design: its own files, and pages anywhere. */
function drawn(ctx: ProjectContext, slug: string, call: DesignCall): { own?: string; page?: string } {
  const rules = loadDesignRules();
  const shell = SHELLS.includes(call.tool);
  const command = shell ? asString(call.input.command) : '';
  const { files, pictures } = shell ? shellTargets(command) : { files: [asString(call.input.file_path) || asString(call.input.notebook_path)].filter(Boolean), pictures: [] };
  const content = shell ? command : [call.input.content, call.input.new_string, call.input.new_source, ...asArray(call.input.edits).map((e) => asRecord(e).new_string)].map((c) => asString(c)).join('\n');
  const markup = looksLikePage(content);
  // Git Bash writes C:/x as /c/x.
  const full = (f: string) => path.resolve(call.cwd, process.platform === 'win32' ? f.replace(/^\/([a-z])\//i, '$1:/') : f).replace(/\\/g, '/');
  const roots = [worktreeFor(ctx.project.root, call.cwd)?.path, ctx.project.root].filter((r) => r !== undefined);
  const item = `/.deir/features/${slug}/`.toLowerCase();
  const inItem = (f: string) => {
    const at = `${full(f).toLowerCase()}/`.indexOf(item);
    return at < 0 ? null : full(f).slice(at + item.length);
  };
  const out: { own?: string; page?: string } = {};
  for (const f of [...files, ...pictures]) {
    const own = inItem(f)?.toLowerCase();
    if (own === rules.file || own === rules.review) out.own = own;
    else if (own === rules.folder || own?.startsWith(`${rules.folder}/`)) out.own ??= rules.folder;
  }
  out.page = files.find((f) => {
    const name = path.posix.basename(f.replace(/\\/g, '/'));
    if (isDocument(name) || isTest(name)) return false;
    // A folder such as tests/ or docs/ says "no page" in the repo only, and never inside .deir.
    const rel = roots.map((r) => path.relative(r, full(f)).replace(/\\/g, '/')).find((r) => !r.startsWith('..') && !path.isAbsolute(r));
    if (rel && !rel.startsWith('.deir/') && rel.toLowerCase().split('/').slice(0, -1).some((p) => rules.uiFiles.except.includes(p))) return false;
    return isUiFile(name) || markup;
  });
  if (!out.page && shell && markup && !files.length && WRITES.test(command)) out.page = 'a script that writes a page';
  return out;
}

/** The item's pictures or pages named anywhere in a call's input; the page as it was may always be shown. */
function showsDesign(slug: string, input: unknown): boolean {
  if (typeof input === 'string') {
    const all = input.replace(/\\/g, '/').matchAll(new RegExp(`\\.deir/features/${slug}/(?:design|evidence/(?:screens|rounds))(?:/[^\\s"'<>]*)?(?![\\w.-])`, 'gi'));
    return [...all].some((m) => !path.posix.basename(m[0]).toLowerCase().startsWith(loadDesignRules().not.current));
  }
  if (Array.isArray(input)) return input.some((x) => showsDesign(slug, x));
  return isRecord(input) && Object.values(input).some((x) => showsDesign(slug, x));
}

/** Write down what the designer and the critic read, and where the critic's look begins and ends. */
function follow(ctx: ProjectContext, slug: string, call: DesignCall): void {
  if (call.role !== 'ui-designer' && call.role !== 'design-critic') return;
  const { root } = ctx.project;
  const command = SHELLS.includes(call.tool) ? asString(call.input.command) : '';
  const text = call.tool === 'Skill' ? `skills/${bareName(asString(call.input.skill))}/SKILL.md` : call.tool === 'Read' ? asString(call.input.file_path) : command;
  for (const m of text.replace(/\\/g, '/').matchAll(/skills\/([\w.-]+)\/SKILL\.md/gi)) noteOpened(root, slug, call.role, m[1]!.toLowerCase());
  if (call.role !== 'design-critic') return;
  beginLook(root, slug, call.agent);
  const first = call.tool === 'Read' ? firstScreen(asString(call.input.file_path)) : undefined;
  if (first) noteFirstScreen(root, slug, first);
  if (/\bhandoff\b/.test(command)) endLook(root, slug, false);
}

/** The critic opens the brief, the spec or design.md as a whole; a search for one line of them is free. */
function readsWords(call: DesignCall): boolean {
  const words = /(^|[\\/\s"'])(brief|spec|design)\.md\b/i;
  if (call.tool === 'Read') return words.test(asString(call.input.file_path));
  return SHELLS.includes(call.tool) && asString(call.input.command).split(/&&|\|\||[;|\n]/).some((c) => /^\s*(cat|head|tail|less|more|sed|awk|type|gc|get-content)\b/i.test(c) && words.test(c));
}

/** Why the designer may not draw yet, or null. */
function notReadyToDraw(ctx: ProjectContext, slug: string): string | null {
  const dir = projectPaths(ctx.project.root).feature(slug);
  const design = readText(path.join(dir, loadDesignRules().file));
  const kind = designKind(design);
  if (!kind) return `before you draw, write design.md with its first line "Kind: ${DESIGN_KINDS.join(' | ')}"`;
  // A page of a product that exists follows its look: there is nothing to ask.
  if (kind !== 'new product') return null;
  const surface = designSurface(design);
  if (!surface) return 'before you draw, write the line "Surface: website | app" under Kind in design.md';
  const brief = readText(path.join(dir, 'brief.md'));
  const open = [...(hasExamples(brief) ? [] : ['"Examples: <sites>", or "Examples: none, go on without"']), ...(surface === 'website' && !hasPhotos(brief) ? ['"Photos: <folder>", or "Photos: none, go on without"'] : [])];
  if (!open.length) return null;
  return `brief.md does not have the human's answer yet: ${open.join('; ')}. ${hasExamples(brief) ? '' : 'Unless the brief names sites they like, find three strong examples yourself and picture each in evidence/examples/ (deir shot <url> --out <folder>); only one that opened properly counts. '}` +
    'Then end with status blocked and one message for the human: these three or their own, their photos, and the facts that are missing. The chief of staff writes the answers in brief.md';
}

/** Why a call may not go through because of a design, or null. Also keeps what the designer and the critic did. */
export function designCall(ctx: ProjectContext, call: DesignCall): string | null {
  const designer = staffed(ctx, 'ui-designer');
  if (!designer) return null;
  const known = Boolean(staffed(ctx, call.role));
  const lead = call.role === 'chief-of-staff' || !known;
  if (call.tool === 'Skill' && lead) {
    const skill = bareName(asString(call.input.skill));
    if (designSkills(ctx, designer).has(skill)) return `${skill} is a design skill, and only ${who(designer)} designs, with Deir's design skills loaded. Hand them the brief; a skill the human named goes along as a reference`;
  }
  if (!call.slug) return null;
  const { slug } = call;
  const feature = loadFeature(ctx.project.root, slug);
  if (!isJudged(feature) || !designRequired(ctx.project, feature)) return null;
  follow(ctx, slug, call);
  if (call.role === 'design-critic' && readsWords(call) && isNewWebsite(readText(path.join(projectPaths(ctx.project.root).feature(slug), loadDesignRules().file)))) {
    const left = firstScreensLeft(ctx.project.root, slug);
    if (left.length) return `look first: open the picture of the first screen on ${left.join(' and ')} (<page>-<screen>-first.png) and write down what you remember, then read the brief and the design`;
  }

  if (call.tool === 'Agent' || call.tool === 'Task') {
    const role = roleForAgentType(ctx.company, call.input.subagent_type);
    if ((role === 'ui-designer' || role === 'design-critic') && looksUsedUp(feature)) return askAboutLooks(feature);
    // A look at the built pages is no look at the design.
    return role === 'design-critic' && designPending(ctx.project, feature).length ? typeWaits(ctx.project, slug) : null;
  }
  if (!INSIDE.has(call.tool)) {
    if (!lead || !showsDesign(slug, call.input)) return null;
    const problem = lookProblem(ctx.project.root, feature);
    return problem ? `the design of ${slug} is not accepted by the design critic yet, so the human does not see it. Missing: ${problem}` : null;
  }
  if (!['Edit', 'Write', 'MultiEdit', 'NotebookEdit', ...SHELLS].includes(call.tool)) return null;

  const { own, page } = drawn(ctx, slug, call);
  if (!own && !page) return null;
  const critic = staffed(ctx, 'design-critic');
  const open = () => designPending(ctx.project, loadFeature(ctx.project.root, slug)).length > 0;
  if (own === loadDesignRules().review) {
    return critic && call.role !== critic.role && open() ? `${own} of ${slug} is written by ${who(critic)} only. Hand the pictures to them` : null;
  }
  if (call.role === designer.role) return page && open() ? notReadyToDraw(ctx, slug) : null;
  const builder = call.role === 'backend-builder' || isUiBuilder(ctx.project, call.role);
  if ((!own && builder) || !open()) return null;
  const what = own ? `${own} of ${slug}` : page;
  return `${what}: the design of ${slug} is open, and only ${who(designer)} draws it, in any folder. Hand them the brief, with everything the human gave`;
}

/** What the lead is told when a message asks for a design or names a design skill: who draws, whatever the message says. */
export function designPromptNote(ctx: ProjectContext, prompt: string): string | null {
  const designer = staffed(ctx, 'ui-designer');
  if (!designer) return null;
  const words = new Set(prompt.toLowerCase().split(/[^a-z0-9-]+/));
  const named = [...designSkills(ctx, designer)].filter((s) => words.has(s));
  const c = classifyRequest(prompt);
  if (!named.length && !(c.kind === 'design' && c.source === 'keyword')) return null;
  const critic = staffed(ctx, 'design-critic');
  return (
    `A design: ${who(designer)} draws it with Deir's design skills, also when the message asks you to design or names a skill. Draw nothing yourself and load no design skill. ` +
    `Put the message in brief.md as it is${named.length ? `, with ${named.join(', ')} as a reference` : ''}, and do not ask about sites or photos yet: for a new website the designer comes back once with three examples and every open question. Write the answers as "Examples: ..." and "Photos: ...". A page of a product that exists follows its look. ` +
    `Show the human only pictures that ${critic ? who(critic) : 'the design critic'} accepted.`
  );
}

/** What the lead is told when its turn ends on a design the critic has not accepted, or null. */
export function designStopNote(ctx: ProjectContext, feature: FeatureStatus): string | null {
  const { project } = ctx;
  if (!isJudged(feature) || !designRequired(project, feature)) return null;
  if (looksUsedUp(feature)) return `The pictures are not accepted by the design critic: ${askAboutLooks(feature)}.`;
  const problem = designFilesIn(project.root, feature.slug).length ? lookProblem(project.root, feature) : null;
  return problem ? `The pictures of ${feature.slug} are not accepted by the design critic yet, so do not show them. Missing: ${problem}.` : null;
}
