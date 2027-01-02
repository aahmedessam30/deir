// deir hook <event>: the Claude Code hooks. Input is the hook JSON on stdin. Exit code 2 blocks
// (PreToolUse), with the reason on stderr. Other events never block; they print hook JSON on stdout.
import path from 'node:path';
import {
  activeFeature, asRecord, asString, checkBudget, checkDod, classifyRequest, decide, describeClassification, eventStore, findAgent,
  featureWait, featureWaitLine, guardInScope, decideToolCall, laneFor, listApprovals, listFeatures, loadContext, loadFeature,
  parseApprovalPrompt, parseKindOverride, pendingLines, projectPaths, readText, changeKind, kindChangeBlock, LOCAL_USER_ID, noteKindOverride, recordTranscriptSpend,
  requestBudgetRaise, sessionContext, tryLoadContext, type ProjectContext, parseStaffIntent, setProjectDepartment, realPath, recordSession,
  loadSession, touchSession, worktreeFor, sessionRoleLines, parseMention, roleTitle, readPreferences, heavyCommandIn, heavyPatterns,
  type SessionKind, findProjectRoot, projectGuard, loadProject, noteSessionName, roleForAgentType, designPending, isUiFile, loadLane,
  recordItemBase, runNext, runNextLine, workingFeature, agentTool, handoffLine, recordAgentEnd, startsAgent, beginLook, designCall, designPromptNote, designStopNote, endLook, takeBackLine,
} from '@deir/core';
import { err, readStdin, UsageError } from '../args.js';
import { deirCommand, syncProject } from '../render.js';

type HookInput = Record<string, unknown>;

function emit(value: unknown): void {
  process.stdout.write(JSON.stringify(value) + '\n');
}

function additionalContext(event: string, text: string): void {
  emit({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });
}

/**
 * The role of the agent that made the call: the subagent's role (agent_id is present only inside a
 * subagent), or the chief of staff for the main session unless it runs as a known Deir agent.
 */
function actorRole(ctx: ProjectContext, input: HookInput): string {
  const type = asString(input.agent_type);
  const known = type ? findAgent(ctx.company, type)?.role : undefined;
  if (known) return known;
  return type && asString(input.agent_id) ? type : 'chief-of-staff';
}

function cwdOf(input: HookInput): string {
  return asString(input.cwd) || process.cwd();
}

/** The item a call belongs to: its worktree's, else its session's, else the project's active one. */
function itemAt(ctx: ProjectContext, input: HookInput, own = worktreeFor(ctx.project.root, cwdOf(input))?.feature): { slug?: string } {
  const { root } = ctx.project;
  const sid = asString(input.session_id);
  const slug = own ?? (sid ? loadSession(root, sid)?.feature : undefined) ?? activeFeature(root);
  return slug && listFeatures(root).includes(slug) ? { slug } : {};
}

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/**
 * Why the backend builder may not write this file, or null. It starts before the design on an item that touches
 * UI, so its file tools do not write pages, components, templates or styles until the design is ready and approved.
 */
function uiWriteTooEarly(ctx: ProjectContext, input: HookInput): string | null {
  if (actorRole(ctx, input) !== 'backend-builder' || !WRITE_TOOLS.has(asString(input.tool_name))) return null;
  const ti = asRecord(input.tool_input);
  const file = asString(ti.file_path) || asString(ti.notebook_path);
  if (!file || !isUiFile(path.basename(file))) return null;
  const root = ctx.project.root;
  const abs = realPath(path.resolve(cwdOf(input), file));
  const wt = worktreeFor(root, abs) ?? worktreeFor(root, cwdOf(input));
  const base = [wt?.path, root].map((b) => (b ? path.relative(realPath(b), abs) : '..')).find((r) => !r.startsWith('..') && !path.isAbsolute(r));
  if (!base || !isUiFile(base)) return null;
  const { slug } = itemAt(ctx, input, wt?.feature);
  if (!slug) return null;
  const pending = designPending(ctx.project, loadFeature(root, slug));
  if (!pending.length) return null;
  return `${base.split(path.sep).join('/')} is a UI file, and the design of ${slug} is not ready. Missing: ${pending.join('; ')}. Keep to the API and the data; the UI is built after the design`;
}

/** PreToolUse: guard rules, then the budget hard stop. Fails closed inside a Deir project. */
function preToolUse(input: HookInput): number {
  const cwd = cwdOf(input);
  if (!guardInScope(cwd)) return 0;
  try {
    // The team's guard rules and this computer's; a guard: block with a mistake throws, and the call is refused.
    const root = findProjectRoot(cwd);
    const policy = root ? projectGuard(loadProject(root)) : undefined;
    const why = decideToolCall(input, { policy });
    if (why) {
      err(`Blocked by Deir guard: ${why}. Ask the human to do this step.`);
      return 2;
    }
    const ctx = tryLoadContext(cwd);
    if (!ctx) return 0;
    const early =
      uiWriteTooEarly(ctx, input) ??
      designCall(ctx, {
        tool: asString(input.tool_name),
        input: asRecord(input.tool_input),
        role: actorRole(ctx, input),
        agent: asString(input.agent_id),
        cwd,
        ...itemAt(ctx, input),
      });
    if (early) {
      err(`Blocked by Deir guard: ${early}.`);
      return 2;
    }
    // The heavy lock: a heavy step runs one session at a time, under "deir heavy run".
    const tool = asString(input.tool_name);
    if (tool === 'Bash' || tool === 'PowerShell') {
      const command = asString(asRecord(input.tool_input).command);
      const heavy = command ? heavyCommandIn(command, heavyPatterns(ctx.project)) : null;
      if (heavy) {
        err(
          `Deir heavy lock: "${heavy}" is a heavy step, and heavy steps run one session at a time. Run it as\n` +
            `  ${deirCommand()} heavy run -- ${/&&|\|\||;|\|/.test(command) ? `"${command.replace(/"/g, '\\"')}"` : command}\n` +
            'It waits its turn, then releases the lock when the command ends. Keep coding meanwhile; lint, typecheck and a single test file or --filter run need no lock.',
        );
        return 2;
      }
    }
    const role = actorRole(ctx, input);
    if ((tool === 'Bash' || tool === 'PowerShell') && role !== 'chief-of-staff' && startsAgent(asString(asRecord(input.tool_input).command))) {
      err('Blocked by Deir guard: only the chief of staff starts other agents ("deir agent run"). Say in your answer which agent should do what.');
      return 2;
    }
    const check = checkBudget(ctx.home, ctx.company, ctx.project, role, workingFeature(ctx.project.root, cwd, asString(input.session_id)));
    if (!check.ok) {
      const a = requestBudgetRaise(ctx.company, ctx.project, check);
      err(`Deir budget hard stop: ${check.reason}. Approval ${a.id} asks the human to raise the budget; ask them in the conversation and wait.`);
      return 2;
    }
    return 0;
  } catch (e) {
    err(`Blocked by Deir guard: the guard failed (${e instanceof Error ? e.message : String(e)}), so the call is refused.`);
    return 2;
  }
}

/**
 * The human overrode the kind of work ("make it a fix", "خليها fix"). Before its build starts, the open item
 * changes kind and starts again from the first step of the new lane (changeKind); otherwise Horus is told to
 * use the kind for the next item.
 */
function kindOverride(ctx: ProjectContext, prompt: string): string | null {
  const kind = parseKindOverride(prompt);
  if (!kind) return null;
  const lane = laneFor(ctx.project, kind);
  if (!ctx.project.lanes.allowed.includes(lane)) {
    return `The human asked to treat the work as a ${kind}, but lane "${lane}" is not allowed in this project (allowed: ${ctx.project.lanes.allowed.join(', ')}). Tell them in one line.`;
  }
  const slug = activeFeature(ctx.project.root);
  if (slug && listFeatures(ctx.project.root).includes(slug)) {
    const f = loadFeature(ctx.project.root, slug);
    if (f.kind === kind) return `The human confirmed ${slug} is a ${kind} (lane ${f.lane}).`;
    if (!kindChangeBlock(ctx.project, f)) {
      const r = changeKind(ctx, slug, kind, { actor: 'human:chat', by: LOCAL_USER_ID });
      return `Deir recorded the human's override: ${slug} is now a ${kind} on lane ${lane} (was ${f.kind} on ${f.lane}). It starts again at ${r.feature.stage}, like a new item${r.withdrawn.length ? `; the pending approvals ${r.withdrawn.map((a) => a.id).join(', ')} are withdrawn` : ''}${r.moved_to ? `; the earlier documents are in ${r.moved_to}` : ''}. Tell them in one line and run the new lane from its first step.`;
    }
    return `The human asked to treat the work as a ${kind}, but ${slug} is past ${f.stage}; it stays a ${f.kind}. If this is about a new request, create it with --kind ${kind}.`;
  }
  noteKindOverride(ctx.project.root, kind, ctx.home);
  return `The human wants the next item treated as a ${kind}: create it with "deir feature new ... --kind ${kind}" (lane ${lane}).`;
}

/** UserPromptSubmit: record a clear approve/reject from the human's own words, and kind overrides. */
function userPromptSubmit(input: HookInput): number {
  const ctx = tryLoadContext(cwdOf(input));
  if (!ctx) return 0;
  const prompt = asString(input.prompt);
  const notes: string[] = [];
  const pending = listApprovals(ctx.project.root, { status: 'pending' });
  const verdict = parseApprovalPrompt(prompt, pending);
  if (verdict.kind === 'decision') {
    const a = decide(ctx, verdict.approval.id, verdict.decision, 'chat', verdict.note);
    const what = `${a.kind}${a.feature ? ` for ${a.feature}` : a.ref ? ` (${a.ref})` : ''}`;
    notes.push(`Deir recorded the human's decision from this message: ${what} ${a.status} (approval ${a.id}, source chat)${a.note ? `, note: ${a.note}` : ''}. Continue the flow accordingly.`);
    const back = takeBackLine(a);
    if (back) notes.push(`Tell the human in one line: ${back}`);
    if (a.kind === 'stack' && a.status === 'approved') {
      // The approved stack is now in project.yaml: re-render the agents for it.
      syncProject(loadContext(ctx.project.root, ctx.home), { githooks: false });
      notes.push('The approved stack is written into the project config and the agents were re-rendered; builders can start.');
    }
  } else if (verdict.kind === 'ambiguous') {
    notes.push([`Deir recorded nothing: ${verdict.reason}. Ask the human which one they mean (they can name the gate, the feature or the id). Pending approvals:`, ...pendingLines(verdict.pending)].join('\n'));
  }
  // "شغّل الماركتنج على المشروع ده" / "enable marketing": the human's own words switch a department.
  const staff = verdict.kind === 'decision' ? null : parseStaffIntent(prompt);
  if (staff && ctx.company.departments.some((d) => d.id === staff.department)) {
    const already = ctx.project.departments?.[staff.department];
    if (already !== staff.on || ctx.project.agents_off?.[staff.department]) {
      setProjectDepartment(ctx.project.root, staff.department, staff.on, 'human:chat');
      syncProject(loadContext(ctx.project.root, ctx.home), { githooks: false });
    }
    const team = ctx.company.departments.find((d) => d.id === staff.department)?.agents.map((x) => x.name).join(', ') ?? '';
    notes.push(
      staff.on
        ? `Deir recorded the human's words: the ${staff.department} department is now ON for ${ctx.project.id} (${team}); its agents were rendered. Tell the human in one line, and how to switch it off ("اقفل ال${staff.department === 'marketing' ? 'ماركتنج' : staff.department}" or "deir staff disable ${staff.department}").`
        : `Deir recorded the human's words: the ${staff.department} department is now OFF for ${ctx.project.id}. Tell the human in one line.`,
    );
  }
  const sid = asString(input.session_id);
  if (sid) {
    touchSession(ctx.project.root, sid);
    noteSessionName(ctx.project.root, sid, asString(input.transcript_path));
  }
  // "@Ptah ..." / "@backend ...": the human addressed one agent; Horus passes it on as is.
  const mention = verdict.kind === 'decision' ? null : parseMention(ctx.company, prompt);
  if (mention && actorRole(ctx, input) === 'chief-of-staff' && mention.agent.role !== 'chief-of-staff') {
    const sign = readPreferences(ctx.home).persona ? ` Start the relayed answer with "${mention.agent.name} · ${roleTitle(mention.agent.role)}:".` : '';
    notes.push(
      !mention.agent.enabled
        ? `The human addressed ${mention.agent.name} (${mention.agent.role}), who is not staffed on this project. Tell the human in one line and how to add the role ("deir staff add ${mention.agent.role}").`
        : agentTool(mention.agent.runtime)
          ? `The human addressed ${mention.agent.name} (${mention.agent.role}) directly, who runs on another AI tool. Pass the message after the mention, as it is, on stdin to "deir agent run ${mention.agent.slug}" (with --question when it asks something and gives no work; see the deir-feature-flow skill), and relay the answer without rewriting it.${sign}`
          : `The human addressed ${mention.agent.name} (${mention.agent.role}) directly. Pass the message after the mention to the ${mention.agent.slug} subagent as it is, with the active feature's context, and relay its answer without rewriting it.${sign}`,
    );
  }
  const design = mention || verdict.kind === 'decision' || actorRole(ctx, input) !== 'chief-of-staff' ? null : designPromptNote(ctx, prompt);
  if (design) notes.push(design);
  const override = kindOverride(ctx, prompt);
  if (override) notes.push(override);
  else if (/^\s*\/feature\b/.test(prompt)) {
    const c = classifyRequest(prompt.replace(/^\s*\/feature\b/, ''));
    notes.push(`Deir's guess for this request: ${describeClassification(c, laneFor(ctx.project, c.kind))} Decide, tell the human the lane in one line, and use --kind.`);
  }
  if (notes.length) additionalContext('UserPromptSubmit', notes.join('\n'));
  return 0;
}

/** SessionStart: company, project, stack, staff, pending approvals, skill warnings. */
function sessionStart(input: HookInput): number {
  const cwd = cwdOf(input);
  const ctx = tryLoadContext(cwd);
  if (!ctx) return 0;
  const role = actorRole(ctx, input);
  const wt = worktreeFor(ctx.project.root, cwd);
  const kind: SessionKind = process.env.DEIR_SESSION_KIND === 'direct' || role !== 'chief-of-staff' ? 'direct' : wt ? 'work' : 'horus';
  const feature = wt?.feature ?? (process.env.DEIR_SESSION_FEATURE || undefined);
  const rec = { kind, role, cwd: realPath(cwd), ...(feature ? { feature } : {}), ...(wt?.lane ? { lane: wt.lane } : {}) };
  const sid = asString(input.session_id);
  if (sid) {
    const isNew = !loadSession(ctx.project.root, sid);
    recordSession(ctx.project.root, { id: sid, ...rec });
    if (isNew) eventStore(ctx.project.root).append({ type: 'session.started', actor: role, session: sid, ...(feature ? { feature } : {}), data: { kind, source: asString(input.source) || 'startup' } });
    noteSessionName(ctx.project.root, sid, asString(input.transcript_path));
  }
  const who = ctx.company.departments.flatMap((d) => d.agents).find((a) => a.role === role);
  // Agent files say "deir" (they may be committed); where that is not on PATH, say how to run it here.
  const cmd = deirCommand();
  const here = cmd === 'deir' ? [] : [`On this machine "deir" is not on PATH: where the agent files say \`deir\`, run ${cmd}.`];
  const text = [sessionContext(ctx), ...here, ...sessionRoleLines(rec, { name: who?.name ?? role, role })].join('\n');
  additionalContext('SessionStart', text);
  return 0;
}

const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** PostToolUse: record reads and writes of feature files, for the handoff graph, and where the item's branch starts. */
function postToolUse(input: HookInput): number {
  const ctx = tryLoadContext(cwdOf(input));
  const tool = asString(input.tool_name);
  if (!ctx || !FILE_TOOLS.has(tool)) return 0;
  const ti = asRecord(input.tool_input);
  const file = asString(ti.file_path) || asString(ti.notebook_path);
  if (!file) return 0;
  // Real paths on both sides: in a worktree the root comes from git (real), the file path as the tool wrote it.
  const written = realPath(path.resolve(cwdOf(input), file));
  if (tool !== 'Read' && path.relative(realPath(projectPaths(ctx.project.root).dir), written).startsWith('..')) {
    // The first files of the work: from here on its branch is there, so write down where it starts.
    const item = workingFeature(ctx.project.root, cwdOf(input), asString(input.session_id));
    if (item) recordItemBase(ctx.project, item, cwdOf(input));
    return 0;
  }
  const rel = path.relative(realPath(projectPaths(ctx.project.root).features), written).split(path.sep);
  const [slug, ...rest] = rel;
  if (!slug || slug === '..' || !rest.length || !listFeatures(ctx.project.root).includes(slug)) return 0;
  eventStore(ctx.project.root).append({
    type: tool === 'Read' ? 'file.read' : 'file.write',
    actor: actorRole(ctx, input),
    feature: slug,
    ...(asString(input.session_id) ? { session: asString(input.session_id) } : {}),
    data: { file: rest.join('/'), tool },
  });
  return 0;
}

/** The last "HANDOFF: to=... files=... status=... note=..." line in a transcript, if any. */
export function lastHandoffLine(transcript: string): Record<string, string> | null {
  const lines = transcript.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? '';
    if (!line.includes('HANDOFF:')) continue;
    let text = '';
    try {
      const content = asRecord(asRecord(JSON.parse(line) as unknown).message).content;
      text = Array.isArray(content) ? content.map((c) => asString(asRecord(c).text)).join('\n') : asString(content);
    } catch {
      continue;
    }
    if (/HANDOFF:\s*\S/.test(text)) return handoffLine(text);
  }
  return null;
}

/**
 * A sub-agent started or stopped: the role its type stands for works, or is done. Only metadata is
 * recorded (role, session, the sub-agent's id, the time); never its prompt or its output. Sub-agent types
 * that stand for no Deir role (general-purpose, Explore, ...) record nothing.
 */
function subagentEvent(ctx: ProjectContext, input: HookInput, type: 'agent.started' | 'agent.stopped'): void {
  const role = roleForAgentType(ctx.company, input.agent_type);
  if (!role) return;
  const plain = (v: string) => (/^[A-Za-z0-9_-]{1,128}$/.test(v) ? v : '');
  const sid = plain(asString(input.session_id));
  const agentId = plain(asString(input.agent_id));
  const session = sid ? loadSession(ctx.project.root, sid) : null;
  const slug = session?.feature ?? activeFeature(ctx.project.root);
  const feature = slug && listFeatures(ctx.project.root).includes(slug) ? slug : undefined;
  if (sid) touchSession(ctx.project.root, sid);
  eventStore(ctx.project.root).append({
    type,
    actor: role,
    ...(feature ? { feature } : {}),
    ...(sid ? { session: sid } : {}),
    ...(agentId ? { data: { agent_id: agentId } } : {}),
  });
}

/** SubagentStart: the sub-agent's role turns busy on the office floor. */
function subagentStart(input: HookInput): number {
  const ctx = tryLoadContext(cwdOf(input));
  if (!ctx) return 0;
  subagentEvent(ctx, input, 'agent.started');
  const { slug } = itemAt(ctx, input);
  if (slug && actorRole(ctx, input) === 'design-critic') beginLook(ctx.project.root, slug, asString(input.agent_id), true);
  return 0;
}

/** SubagentStop and Stop: spend, the subagent's handoff line, status, and what the DoD still misses. */
function stopEvent(input: HookInput, subagent: boolean): number {
  const ctx = tryLoadContext(cwdOf(input));
  if (!ctx) return 0;
  const role = subagent ? actorRole(ctx, input) : 'chief-of-staff';
  const transcript = asString(subagent ? input.agent_transcript_path : input.transcript_path);
  const notes: string[] = [];
  const sid = asString(input.session_id);
  const worked = workingFeature(ctx.project.root, cwdOf(input), sid);
  if (transcript) recordTranscriptSpend(ctx.home, ctx.company, ctx.project, role, transcript, { ...(sid ? { session: sid } : {}), ...(worked ? { feature: worked } : {}) });
  if (subagent) subagentEvent(ctx, input, 'agent.stopped');
  else if (asString(input.session_id)) noteSessionName(ctx.project.root, asString(input.session_id), asString(input.transcript_path));
  if (subagent && role === 'design-critic') {
    const { slug: looked } = itemAt(ctx, input);
    if (looked) endLook(ctx.project.root, looked);
  }
  const slug = activeFeature(ctx.project.root);
  if (!slug || !listFeatures(ctx.project.root).includes(slug)) return 0;

  if (subagent) {
    notes.push(...recordAgentEnd(ctx, slug, role, transcript ? lastHandoffLine(readText(transcript)) : null));
  }

  // Waiting on purpose (a gate, or a pause the human asked for): say that, not the whole Definition of Done.
  const feature = loadFeature(ctx.project.root, slug);
  const unseen = subagent ? null : designStopNote(ctx, feature);
  if (unseen) notes.push(unseen);
  const wait = featureWait(ctx.project.root, feature);
  if (wait) {
    notes.push(featureWaitLine(feature, wait));
    emit({ systemMessage: `Deir: ${notes.join(' ')}` });
    return 0;
  }
  // The runner's loop is not through yet: say who goes next and why, in one line, instead of the whole DoD.
  const run = runNext(ctx.project, slug);
  const steps = loadLane(feature.lane).steps;
  const atBuild = steps.findIndex((s) => s.id === feature.stage) >= steps.findIndex((s) => s.role === 'builders');
  if (run.held || run.pages_wait || (run.active && run.stage !== 'passed' && atBuild)) {
    notes.push(runNextLine(run));
    emit({ systemMessage: `Deir: ${notes.join(' ')}` });
    return 0;
  }
  const dod = checkDod(ctx.project, slug, run.pages ? { pages: { ok: true, text: run.pages, who: [] } } : {});
  notes.push(dod.ok ? `Definition of Done passes for ${slug}: ready for the human to merge.` : `Definition of Done for ${slug} still misses: ${dod.missing.join('; ')}.`);
  emit({ systemMessage: `Deir: ${notes.join(' ')}` });
  return 0;
}

/** deir hook <event> */
export async function hookCommand(argv: string[]): Promise<number> {
  const event = argv[0];
  const raw = await readStdin();
  let input: HookInput;
  try {
    input = asRecord(JSON.parse(raw || '{}') as unknown);
  } catch {
    if (event === 'pre-tool-use') {
      err('Blocked by Deir guard: could not read the hook input.');
      return 2;
    }
    return 0;
  }
  if (event === 'pre-tool-use') return preToolUse(input);
  if (!HOOK_EVENTS.has(event ?? '')) throw new UsageError(`usage: deir hook <${[...HOOK_EVENTS].join('|')}>`);
  // Every other hook only records and informs: it never fails or blocks the session, whatever its input.
  try {
    return otherHook(event!, input);
  } catch {
    return 0;
  }
}

const HOOK_EVENTS = new Set(['pre-tool-use', 'post-tool-use', 'user-prompt-submit', 'session-start', 'subagent-start', 'subagent-stop', 'stop']);

function otherHook(event: string, input: HookInput): number {
  switch (event) {
    case 'user-prompt-submit':
      return userPromptSubmit(input);
    case 'session-start':
      return sessionStart(input);
    case 'post-tool-use':
      return postToolUse(input);
    case 'subagent-start':
      return subagentStart(input);
    case 'subagent-stop':
      return stopEvent(input, true);
    case 'stop':
      return stopEvent(input, false);
    default:
      return 0;
  }
}
