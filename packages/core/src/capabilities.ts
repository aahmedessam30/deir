// Capability registry. Agents name capabilities ("code-review"); capabilities.yaml binds each one to a
// skill, or to several skills used together, per stack. Layers: template, then
// DEIR_HOME/companies/<org>/capabilities.yaml, then the repo's .deir/capabilities.yaml (later wins).
// .deir/capabilities.lock.json records what was reviewed, skill by skill: the reference and ref, a
// sha256 content hash, a scan and the review state. A swap replaces one skill or the whole set; an add
// adds one skill; both mark the changed skills pending-review and ask the human for a "skill" approval.
import fs from 'node:fs';
import path from 'node:path';
import { projectPaths } from './paths.js';
import { nowIso, readJson, readYaml, writeJson, writeYaml } from './util/fs.js';
import { asArray, asRecord, asString, asStringList, isRecord, optString } from './util/coerce.js';
import { hashPath, sha256 } from './util/hash.js';
import { scanSkill } from './skill-scan.js';
import { requestApproval } from './approvals.js';
import { eventStore } from './events.js';
import { enabledAgents, templateDir } from './company.js';
import { stackIds } from './stacks.js';
import { saveProject } from './project.js';
import type {
  Approval, CapabilityBinding, CapabilityDef, CapabilityLock, CapabilityLockEntry, Company, Project, ReviewState, SkillLockEntry,
  SkillRef, SkillScan, Stack,
} from './types.js';

/** A capability resolved for a project. */
export interface ResolvedCapability {
  id: string;
  binding: CapabilityBinding;
  /** "pin", "stack:<id>" or "default". */
  via: string;
  /** An optional capability that is on for this project. */
  optional?: boolean;
  /** Its skills a person chose (an override of the organization or the project), by memberId; absent: all from the catalog. */
  chosen?: string[];
}

/** Read one skill: "pack:skill" or { skill, source, ref, license, path }. */
export function parseSkillRef(v: unknown): SkillRef | undefined {
  if (typeof v === 'string' && v) return { skill: v };
  const r = asRecord(v);
  const skill = asString(r.skill);
  if (!skill) return undefined;
  const m: SkillRef = { skill };
  for (const k of ['source', 'ref', 'license', 'path'] as const) {
    const val = optString(r[k]);
    if (val) m[k] = val;
  }
  const omit = asStringList(r.omit);
  if (omit.length) m.omit = omit;
  return m;
}

/** Read a binding: one skill (string or map) or `{ skills: [...] }`, used together. */
export function parseBinding(v: unknown): CapabilityBinding | undefined {
  if (isRecord(v) && Array.isArray(v.skills)) {
    const skills = asArray(v.skills).map(parseSkillRef).filter((m): m is SkillRef => !!m);
    return skills.length ? { skills } : undefined;
  }
  const one = parseSkillRef(v);
  return one ? { skills: [one] } : undefined;
}

/** The YAML form of a binding: the single-skill map for one skill, `{ skills: [...] }` for several. */
export function bindingToYaml(b: CapabilityBinding): Record<string, unknown> {
  const clean = (m: SkillRef) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined && v !== ''));
  return b.skills.length === 1 && b.skills[0] ? clean(b.skills[0]) : { skills: b.skills.map(clean) };
}

/** A short label: "pack:skill" or "a + b + c". */
export function bindingLabel(b: CapabilityBinding): string {
  return b.skills.map((m) => m.skill).join(' + ');
}

/** Identity of a skill within a binding: its source and its name. */
export function memberId(m: Pick<SkillRef, 'skill' | 'source'>): string {
  return `${m.source ?? ''}#${m.skill}`;
}

function sameMember(a: SkillRef | SkillLockEntry, b: SkillRef | SkillLockEntry): boolean {
  return memberId(a) === memberId(b) && (a.ref ?? '') === (b.ref ?? '') && (a.path ?? '') === (b.path ?? '');
}

/**
 * Parse "<source>@<ref>" (the ref after the last @ that is followed by no slash), e.g.
 * "https://github.com/org/skills@3f9c1a2" or "org/skills@v1.2". A missing ref is "to-pin".
 */
export function parseSourceRef(text: string): { source: string; ref: string } {
  const at = text.lastIndexOf('@');
  if (at > 0 && !text.slice(at + 1).includes('/') && !text.slice(at + 1).includes(':') && text.slice(at + 1)) {
    return { source: text.slice(0, at), ref: text.slice(at + 1) };
  }
  return { source: text, ref: 'to-pin' };
}

function mergeLayer(into: Map<string, CapabilityDef>, file: string): void {
  if (!fs.existsSync(file)) return;
  for (const [id, raw] of Object.entries(asRecord(asRecord(readYaml(file, {})).capabilities))) {
    const r = asRecord(raw);
    const cur: CapabilityDef = into.get(id) ?? { id, description: '', by_stack: {} };
    const description = optString(r.description);
    if (description) cur.description = description;
    if (typeof r.optional === 'boolean') cur.optional = r.optional;
    if (typeof r.on_by_default === 'boolean') cur.on_by_default = r.on_by_default;
    const def = parseBinding(r.default);
    if (def) cur.default = def;
    const pin = parseBinding(r.pin);
    if (pin) cur.pin = pin;
    for (const [stack, b] of Object.entries(asRecord(r.by_stack))) {
      const binding = parseBinding(b);
      if (binding) cur.by_stack[stack] = binding;
    }
    into.set(id, cur);
  }
}

/** The project's override file. */
function projectOverrideFile(root: string): string {
  return projectPaths(root).capabilities;
}

/** All capabilities for a project: template, then company, then project overrides. */
export function loadCapabilities(project: Project, company: Company, _home: string): Map<string, CapabilityDef> {
  const out = new Map<string, CapabilityDef>();
  mergeLayer(out, path.join(templateDir(company.template), 'capabilities.yaml'));
  mergeLayer(out, path.join(company.dir, 'capabilities.yaml'));
  mergeLayer(out, projectOverrideFile(project.root));
  return out;
}

/** The skills the template's catalog names. A bound skill that is not among them is a person's own choice. */
function catalogMembers(template: string): Set<string> {
  return membersOf([path.join(templateDir(template), 'capabilities.yaml')]);
}

/** The skills the organization or the project binds itself, also one the catalog names as well: a person chose them. */
export function boundMembers(project: Project, company: Company): Set<string> {
  return membersOf([path.join(company.dir, 'capabilities.yaml'), projectOverrideFile(project.root)]);
}

/** Every skill these files bind, by memberId. */
function membersOf(files: string[]): Set<string> {
  const defs = files.flatMap((file) => {
    const one = new Map<string, CapabilityDef>();
    mergeLayer(one, file);
    return [...one.values()];
  });
  return new Set(defs.flatMap((d) => [d.default, d.pin, ...Object.values(d.by_stack)]).flatMap((b) => b?.skills ?? []).map(memberId));
}

/** Resolve one capability for a stack: pin, then the first matching by_stack entry, then default. */
export function resolveCapability(def: CapabilityDef, stack: Stack): ResolvedCapability | null {
  if (def.pin) return { id: def.id, binding: def.pin, via: 'pin' };
  const ids = new Set(stackIds(stack));
  for (const [stackId, binding] of Object.entries(def.by_stack)) {
    if (ids.has(stackId)) return { id: def.id, binding, via: `stack:${stackId}` };
  }
  return def.default ? { id: def.id, binding: def.default, via: 'default' } : null;
}

/**
 * True when a capability is on for the project: not optional, pinned, switched on in project.yaml, or on
 * by default and not switched off there.
 */
export function capabilityOn(project: Project, def: CapabilityDef | undefined): boolean {
  if (!def?.optional || def.pin) return true;
  if ((project.optional_capabilities_off ?? []).includes(def.id)) return false;
  return (project.optional_capabilities ?? []).includes(def.id) || def.on_by_default === true;
}

/**
 * Switch an optional capability on or off for the project and save project.yaml. The choice is kept
 * either way, so a capability that is on by default stays off once switched off. Switching one on is
 * the human's review of its pinned skills: they are locked; nothing else in the lock changes.
 */
export function setOptionalCapability(project: Project, company: Company, home: string, cap: string, on: boolean): void {
  const def = loadCapabilities(project, company, home).get(cap);
  if (!def?.optional) throw new Error(`"${cap}" is not an optional capability`);
  const onList = new Set(project.optional_capabilities ?? []);
  const offList = new Set(project.optional_capabilities_off ?? []);
  (on ? onList : offList).add(cap);
  (on ? offList : onList).delete(cap);
  if (onList.size) project.optional_capabilities = [...onList].sort();
  else delete project.optional_capabilities;
  if (offList.size) project.optional_capabilities_off = [...offList].sort();
  else delete project.optional_capabilities_off;
  saveProject(project);
  if (on) lockCapabilities(project, company, home, cap);
}

/** Capabilities used by the enabled agents, resolved for the project's stack. Optional ones only when switched on. */
export function resolveAll(project: Project, company: Company, home: string): ResolvedCapability[] {
  const defs = loadCapabilities(project, company, home);
  const used = new Set(enabledAgents(company).flatMap((a) => a.capabilities));
  for (const id of defs.keys()) if (defs.get(id)?.pin) used.add(id);
  const catalog = catalogMembers(company.template);
  const out: ResolvedCapability[] = [];
  for (const id of [...used].sort()) {
    const def = defs.get(id);
    if (!capabilityOn(project, def)) continue;
    const r = def && resolveCapability(def, project.stack);
    if (!r) continue;
    const chosen = r.binding.skills.map(memberId).filter((m) => !catalog.has(m));
    out.push({ ...r, ...(def.optional && !def.pin ? { optional: true } : {}), ...(chosen.length ? { chosen } : {}) });
  }
  return out;
}

function parseScan(v: unknown): SkillScan {
  const r = asRecord(v);
  const status = r.status === 'clean' || r.status === 'flagged' ? r.status : 'not-scanned';
  return { status, findings: asArray(r.findings).map((f) => asString(f)).filter(Boolean) };
}

function parseReview(v: unknown): ReviewState {
  return v === 'approved' || v === 'rejected' ? v : 'pending-review';
}

function parseSkillLock(v: unknown): SkillLockEntry | null {
  const r = asRecord(v);
  const skill = asString(r.skill);
  const hash = asString(r.sha256);
  if (!skill || !hash) return null;
  const e: SkillLockEntry = {
    skill,
    sha256: hash,
    hash_of: r.hash_of === 'content' ? 'content' : 'descriptor',
    scan: parseScan(r.scan),
    review: parseReview(r.review),
    locked_at: asString(r.locked_at),
  };
  for (const k of ['source', 'ref', 'path', 'approval_id'] as const) {
    const val = optString(r[k]);
    if (val) e[k] = val;
  }
  return e;
}

function capEntry(skills: SkillLockEntry[]): CapabilityLockEntry {
  return {
    label: skills.map((m) => m.skill).join(' + '),
    skills,
    review: skills.every((m) => m.review === 'approved') ? 'approved' : skills.some((m) => m.review === 'rejected') ? 'rejected' : 'pending-review',
    locked_at: nowIso(),
  };
}

/** Read the lock file (empty when there is none). Entries from before multi-skill bindings are converted. */
export function readLock(root: string): CapabilityLock {
  const raw = asRecord(readJson(projectPaths(root).lock, {}));
  const caps: Record<string, CapabilityLockEntry> = {};
  for (const [id, v] of Object.entries(asRecord(raw.capabilities))) {
    const r = asRecord(v);
    if (Array.isArray(r.skills)) {
      const skills = r.skills.map(parseSkillLock).filter((m): m is SkillLockEntry => !!m);
      if (skills.length) caps[id] = { ...capEntry(skills), locked_at: asString(r.locked_at) };
    } else if (typeof r.sha256 === 'string') {
      // v0 format: one skill per capability, with "ref" holding the skill name.
      const one = parseSkillLock({ ...r, skill: asString(r.ref) });
      if (one) caps[id] = { ...capEntry([one]), locked_at: asString(r.locked_at) };
    }
  }
  return { version: 1, capabilities: caps };
}

/** Write the lock file. */
export function writeLock(root: string, lock: CapabilityLock): void {
  writeJson(projectPaths(root).lock, { version: 2, capabilities: lock.capabilities });
}

/** Hash and scan one skill: its local folder when it has one, otherwise its descriptor (name, source, ref). */
export function fingerprint(root: string, m: SkillRef): Pick<SkillLockEntry, 'sha256' | 'hash_of' | 'scan'> {
  if (m.path) {
    const abs = path.resolve(root, m.path);
    if (fs.existsSync(abs)) return { sha256: hashPath(abs).sha256, hash_of: 'content', scan: scanSkill(abs) };
  }
  const descriptor = JSON.stringify({ skill: m.skill, source: m.source ?? '', path: m.path ?? '', ...(m.ref ? { ref: m.ref } : {}), ...(m.omit ? { omit: m.omit } : {}) });
  return { sha256: sha256(descriptor), hash_of: 'descriptor', scan: { status: 'not-scanned', findings: [] } };
}

function skillEntry(root: string, m: SkillRef, review: ReviewState, approvalId?: string): SkillLockEntry {
  const e: SkillLockEntry = { skill: m.skill, ...fingerprint(root, m), review, locked_at: nowIso() };
  if (m.source) e.source = m.source;
  if (m.ref) e.ref = m.ref;
  if (m.path) e.path = m.path;
  if (approvalId) e.approval_id = approvalId;
  return e;
}

/**
 * Lock every resolved capability (or only `only`) as reviewed, skill by skill. Skills still waiting for a "skill" approval
 * keep their pending state: only the human's decision on that approval changes them.
 */
export function lockCapabilities(project: Project, company: Company, home: string, only?: string): CapabilityLock {
  const lock = readLock(project.root);
  const next: CapabilityLock = { version: 1, capabilities: {} };
  for (const r of resolveAll(project, company, home)) {
    const kept = lock.capabilities[r.id];
    if (only && r.id !== only) {
      // Only one capability is locked: every other entry stays as it was.
      if (kept) next.capabilities[r.id] = kept;
      continue;
    }
    const old = kept?.skills ?? [];
    next.capabilities[r.id] = capEntry(
      r.binding.skills.map((m) => {
        const prev = old.find((o) => sameMember(o, m));
        return prev && prev.review === 'pending-review' ? prev : skillEntry(project.root, m, 'approved');
      }),
    );
  }
  writeLock(project.root, next);
  return next;
}

/**
 * Record the human's install of catalog skills as their review: each capability member whose id is in `ids`
 * is locked as approved at what resolves now (a skill waiting for a "skill" approval keeps that state). The
 * other members keep their entries. Returns the capabilities whose lock changed.
 */
export function reviewInstalled(project: Project, company: Company, home: string, ids: Iterable<string>): string[] {
  const want = new Set(ids);
  const lock = readLock(project.root);
  const changed: string[] = [];
  for (const r of resolveAll(project, company, home)) {
    if (!r.binding.skills.some((m) => want.has(memberId(m)))) continue;
    const old = lock.capabilities[r.id]?.skills ?? [];
    let touched = false;
    const skills: SkillLockEntry[] = [];
    for (const m of r.binding.skills) {
      const exact = old.find((o) => sameMember(o, m));
      const reviewed = exact?.review === 'approved' && exact.sha256 === fingerprint(project.root, m).sha256;
      if (!want.has(memberId(m)) || exact?.review === 'pending-review' || reviewed) {
        const keep = exact ?? old.find((o) => memberId(o) === memberId(m));
        if (keep) skills.push(keep);
        continue;
      }
      skills.push(skillEntry(project.root, m, 'approved'));
      touched = true;
    }
    if (!touched) continue;
    lock.capabilities[r.id] = capEntry(skills);
    changed.push(r.id);
  }
  if (changed.length) writeLock(project.root, lock);
  return changed;
}

/** True when the lock has an entry for exactly this member of the capability (any review state). */
export function memberLocked(lock: CapabilityLock, cap: string, m: SkillRef): boolean {
  return !!lock.capabilities[cap]?.skills.some((o) => sameMember(o, m));
}

/** Result of comparing the lock with what resolves now. Multi-skill items are named "<cap>/<skill>". */
export interface VerifyReport {
  ok: boolean;
  /** Content changed since it was locked. */
  changed: string[];
  /** Now resolves to a different skill (or ref) than the one locked, or a locked skill was removed. */
  rebound: string[];
  /** Resolves but has no lock entry. */
  unlocked: string[];
  /** Waiting for the human's "skill" approval. */
  pending: string[];
  /** The scan found risky instructions. */
  flagged: string[];
}

/** Compare the lock with the current resolution and content hashes, skill by skill. */
export function verifyCapabilities(project: Project, company: Company, home: string): VerifyReport {
  const lock = readLock(project.root);
  const rep: VerifyReport = { ok: true, changed: [], rebound: [], unlocked: [], pending: [], flagged: [] };
  const push = (list: string[], v: string) => {
    if (!list.includes(v)) list.push(v);
  };
  for (const r of resolveAll(project, company, home)) {
    const e = lock.capabilities[r.id];
    if (!e) {
      rep.unlocked.push(r.id);
      continue;
    }
    const multi = r.binding.skills.length > 1;
    const name = (m: { skill: string }) => (multi ? `${r.id}/${m.skill}` : r.id);
    for (const m of r.binding.skills) {
      const same = e.skills.find((o) => memberId(o) === memberId(m));
      if (!same) {
        push(e.skills.length === 1 && !multi ? rep.rebound : rep.unlocked, name(m));
        continue;
      }
      if (!sameMember(same, m)) push(rep.rebound, name(m));
      else if (fingerprint(project.root, m).sha256 !== same.sha256) push(rep.changed, name(m));
      if (same.review === 'pending-review') push(rep.pending, name(m));
      if (same.scan.status === 'flagged') push(rep.flagged, name(m));
    }
    for (const o of e.skills) {
      if (!r.binding.skills.some((m) => memberId(m) === memberId(o))) push(rep.rebound, multi || e.skills.length > 1 ? `${r.id}/${o.skill}` : r.id);
    }
  }
  rep.ok = !rep.changed.length && !rep.rebound.length && !rep.unlocked.length && !rep.pending.length;
  return rep;
}

/** One-line warnings for a verify report (empty when all is well). */
export function verifyWarnings(rep: VerifyReport): string[] {
  const w: string[] = [];
  if (rep.changed.length) w.push(`skill content changed since it was reviewed: ${rep.changed.join(', ')}`);
  if (rep.rebound.length) w.push(`capability bound to a different skill than the reviewed one: ${rep.rebound.join(', ')}`);
  if (rep.unlocked.length) w.push(`capabilities never reviewed: ${rep.unlocked.join(', ')}`);
  if (rep.pending.length) w.push(`skill swaps waiting for the human's approval: ${rep.pending.join(', ')}`);
  if (rep.flagged.length) w.push(`skills the scan flagged (read before use): ${rep.flagged.join(', ')}`);
  return w;
}

/** Options for a swap or an add. */
export interface SwapOptions {
  /** Bind for one stack id only (by_stack); otherwise pin for the whole project. */
  stack?: string;
  description?: string;
  /** Replace only this skill of the current set (by skill name), keeping the others. */
  member?: string;
  actor: string;
}

function writeProjectBinding(root: string, cap: string, scope: string, binding: CapabilityBinding | undefined, description?: string): void {
  const file = projectOverrideFile(root);
  const doc = asRecord(readYaml(file, {}));
  const caps = asRecord(doc.capabilities);
  const cur = asRecord(caps[cap]);
  if (description) cur.description = description;
  if (scope === 'pin') {
    if (binding) cur.pin = bindingToYaml(binding);
    else delete cur.pin;
  } else {
    const by = asRecord(cur.by_stack);
    if (binding) by[scope] = bindingToYaml(binding);
    else delete by[scope];
    cur.by_stack = by;
  }
  caps[cap] = cur;
  writeYaml(file, { capabilities: caps }, 'Project overrides of capabilities.yaml. Written by "deir cap swap|add|add-skill"; a change waits for the human\'s "skill" approval.');
}

/** Write a new binding, lock its changed skills as pending, ask the human, and record the event. */
function proposeBinding(
  project: Project, cap: string, scope: string, next: CapabilityBinding,
  previous: CapabilityBinding | undefined, before: CapabilityBinding | undefined, title: string, actor: string, description?: string,
): { approval: Approval; entry: CapabilityLockEntry } {
  const changed = next.skills.filter((m) => !(before?.skills ?? []).some((b) => sameMember(b, m)));
  writeProjectBinding(project.root, cap, scope, next, description);
  const approval = requestApproval(project.root, {
    kind: 'skill',
    title,
    ref: cap,
    requested_by: actor,
    data: {
      capability: cap,
      scope,
      next: bindingToYaml(next),
      changed: changed.map((m) => m.skill),
      ...(previous ? { previous: bindingToYaml(previous) } : {}),
    },
  });
  const lock = readLock(project.root);
  const old = lock.capabilities[cap]?.skills ?? [];
  const entry = capEntry(
    next.skills.map((m) => {
      if (changed.includes(m)) return skillEntry(project.root, m, 'pending-review', approval.id);
      return old.find((o) => sameMember(o, m)) ?? skillEntry(project.root, m, 'pending-review', approval.id);
    }),
  );
  lock.capabilities[cap] = entry;
  writeLock(project.root, lock);
  eventStore(project.root).append({ type: 'capability.swapped', actor, data: { capability: cap, scope, skills: next.skills.map((m) => m.skill), changed: changed.map((m) => m.skill), approval: approval.id } });
  return { approval, entry };
}

/**
 * Rebind a capability for this project (or add a new one): replace the whole set with `binding`, or,
 * with `member`, replace only that skill of the current set. The changed skills wait for the human's
 * "skill" approval; rejecting it restores the previous binding.
 */
export function swapCapability(project: Project, company: Company, home: string, cap: string, binding: CapabilityBinding, opts: SwapOptions): { approval: Approval; entry: CapabilityLockEntry } {
  if (!binding.skills.length) throw new Error('a binding needs at least one skill');
  const def = loadCapabilities(project, company, home).get(cap);
  if (!def && !opts.description) throw new Error(`unknown capability "${cap}". To add one, give a description (--description).`);
  const scope = opts.stack ? opts.stack : 'pin';
  const previous = def ? (scope === 'pin' ? def.pin : def.by_stack[scope]) : undefined;
  const before = def ? resolveCapability(def, project.stack)?.binding : undefined;
  let next = binding;
  if (opts.member) {
    const base = previous ?? before;
    if (!base) throw new Error(`capability ${cap} has no skills to replace`);
    const idx = base.skills.findIndex((m) => m.skill === opts.member || memberId(m) === opts.member);
    if (idx < 0) throw new Error(`capability ${cap} has no skill "${opts.member}" (skills: ${base.skills.map((m) => m.skill).join(', ')})`);
    if (binding.skills.length !== 1) throw new Error('replace one skill with exactly one skill');
    next = { skills: base.skills.map((m, i) => (i === idx ? (binding.skills[0] as SkillRef) : m)) };
  }
  const title = `${def ? 'Swap' : 'Add'} capability ${cap}: ${before ? `${bindingLabel(before)} -> ` : ''}${bindingLabel(next)}`;
  return proposeBinding(project, cap, scope, next, previous, before, title, opts.actor, def ? undefined : opts.description);
}

/** Add one skill to a capability's set (used together with the others). The new skill waits for approval. */
export function addCapabilitySkill(project: Project, company: Company, home: string, cap: string, skill: SkillRef, opts: { stack?: string; actor: string }): { approval: Approval; entry: CapabilityLockEntry } {
  const def = loadCapabilities(project, company, home).get(cap);
  if (!def) throw new Error(`unknown capability "${cap}". Add it first with "deir cap add".`);
  const scope = opts.stack ? opts.stack : 'pin';
  const previous = scope === 'pin' ? def.pin : def.by_stack[scope];
  const before = resolveCapability(def, project.stack)?.binding;
  const base = previous ?? before ?? { skills: [] };
  if (base.skills.some((m) => memberId(m) === memberId(skill))) throw new Error(`capability ${cap} already has ${skill.skill} from ${skill.source ?? 'this source'}; use "deir cap swap --member" to change it`);
  const next: CapabilityBinding = { skills: [...base.skills, skill] };
  return proposeBinding(project, cap, scope, next, previous, before, `Add skill ${skill.skill}${skill.source ? ` (${skill.source}${skill.ref ? `@${skill.ref}` : ''})` : ''} to capability ${cap}`, opts.actor);
}

/** Apply the human's decision on a "skill" approval to the lock (and restore the binding on reject). */
export function applySkillDecision(project: Project, company: Company, home: string, approval: Approval): void {
  const data = asRecord(approval.data);
  const cap = asString(data.capability, approval.ref ?? '');
  if (!cap) return;
  const scope = asString(data.scope, 'pin');
  if (approval.status === 'rejected') writeProjectBinding(project.root, cap, scope, parseBinding(data.previous));
  const def = loadCapabilities(project, company, home).get(cap);
  const resolved = def ? resolveCapability(def, project.stack) : null;
  const lock = readLock(project.root);
  if (resolved) {
    const old = lock.capabilities[cap]?.skills ?? [];
    lock.capabilities[cap] = capEntry(
      resolved.binding.skills.map((m) => {
        const prev = old.find((o) => sameMember(o, m));
        // Approved stays approved; a skill pending on another approval stays pending; the rest was just decided.
        if (prev && (prev.review === 'approved' || (prev.review === 'pending-review' && prev.approval_id && prev.approval_id !== approval.id))) return prev;
        return skillEntry(project.root, m, 'approved', approval.id);
      }),
    );
  } else delete lock.capabilities[cap];
  writeLock(project.root, lock);
}
