// deir cap list|add|swap|add-skill|verify|lock|on|off: the capability registry of a project. A capability is
// bound to one skill or to several skills used together; each skill is locked and verified on its own.
import {
  addCapabilitySkill, bindingLabel, loadCapabilities, saveProject, loadContext, lockCapabilities, parseSourceRef, readLock, resolveAll,
  swapCapability, verifyCapabilities, verifyWarnings, type CapabilityBinding, type CapabilityLockEntry, type SkillRef,
} from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError } from '../args.js';
import { renderContext } from '../render.js';
import { renderRuntimes } from '@deir/adapters';

function skillFrom(a: { need(n: string): string; str(n: string): string | undefined }): SkillRef {
  const m: SkillRef = { skill: a.need('skill') };
  for (const k of ['source', 'ref', 'license', 'path'] as const) {
    const v = a.str(k);
    if (v) m[k] = v;
  }
  return m;
}

function pendingLine(entry: CapabilityLockEntry): string {
  return entry.skills
    .map((m) => `${m.skill}: ${m.review}, scan ${m.scan.status}${m.scan.findings.length ? ` (${m.scan.findings.join('; ')})` : ''}`)
    .join(' | ');
}

/** deir cap ... */
export function capCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  const ctx = loadContext();
  const { project, company, home } = ctx;
  if (sub === 'list') {
    const a = parse(rest, { json: { type: 'boolean' } });
    const lock = readLock(project.root);
    const resolved = resolveAll(project, company, home);
    if (a.bool('json')) {
      outJson({ defined: [...loadCapabilities(project, company, home).values()], resolved, lock });
      return 0;
    }
    for (const r of resolved) {
      const e = lock.capabilities[r.id];
      out(`${r.id.padEnd(16)} ${bindingLabel(r.binding)}  [${r.via}]  ${e ? e.review : 'not locked'}`);
      for (const m of r.binding.skills) {
        const l = e?.skills.find((x) => x.skill === m.skill && (x.source ?? '') === (m.source ?? ''));
        out(`  - ${m.skill}${m.source ? ` ${m.source}` : ''}${m.ref ? `@${m.ref}` : ''}: ${l ? `${l.review}, ${l.hash_of} ${l.sha256.slice(0, 12)}, scan ${l.scan.status}` : 'not locked'}`);
      }
    }
    return 0;
  }
  if (sub === 'add' || sub === 'swap') {
    const a = parse(rest, {
      skill: { type: 'string' }, source: { type: 'string' }, ref: { type: 'string' }, license: { type: 'string' }, path: { type: 'string' },
      stack: { type: 'string' }, description: { type: 'string' }, member: { type: 'string' }, by: { type: 'string' },
    });
    const cap = a.positionals[0];
    if (!cap) {
      throw new UsageError(`usage: deir cap ${sub} <capability> --skill <ref> [--source <url>] [--ref <commit>] [--path <dir>] [--stack <id>]${sub === 'add' ? ' --description <text>' : ' [--member <skill to replace>]'}`);
    }
    if (sub === 'add' && loadCapabilities(project, company, home).has(cap)) throw new UsageError(`capability ${cap} exists; use "deir cap swap" or "deir cap add-skill"`);
    if (sub === 'add' && !a.str('description')) throw new UsageError('--description is required for a new capability');
    const binding: CapabilityBinding = { skills: [skillFrom(a)] };
    const { approval, entry } = swapCapability(project, company, home, cap, binding, {
      actor: a.str('by') ?? 'chief-of-staff',
      ...(a.str('stack') ? { stack: a.str('stack') } : {}),
      ...(a.str('description') ? { description: a.str('description') } : {}),
      ...(a.str('member') ? { member: a.str('member') } : {}),
    });
    renderRuntimes(renderContext(ctx), project.runtimes);
    out(`${cap} -> ${entry.label} is pending review (${pendingLine(entry)})`, `approval ${approval.id} asks the human; they answer in the conversation or on the dashboard.`);
    return 0;
  }
  if (sub === 'add-skill') {
    const a = parse(rest, { skill: { type: 'string' }, license: { type: 'string' }, path: { type: 'string' }, stack: { type: 'string' }, by: { type: 'string' } });
    const [cap, src] = a.positionals;
    if (!cap || !src) throw new UsageError('usage: deir cap add-skill <capability> <source>@<ref> --skill <name> [--license <id>] [--path <dir>] [--stack <id>]');
    const { source, ref } = parseSourceRef(src);
    const skill: SkillRef = { skill: a.need('skill'), source, ref };
    if (a.str('license')) skill.license = a.str('license');
    if (a.str('path')) skill.path = a.str('path');
    const { approval, entry } = addCapabilitySkill(project, company, home, cap, skill, { actor: a.str('by') ?? 'chief-of-staff', ...(a.str('stack') ? { stack: a.str('stack') } : {}) });
    renderRuntimes(renderContext(ctx), project.runtimes);
    out(
      `${cap} now uses ${entry.skills.length} skills together: ${entry.label}. ${skill.skill} is pending review${ref === 'to-pin' ? ' (no ref given: pin it to a reviewed commit)' : ''}.`,
      `approval ${approval.id} asks the human; they answer in the conversation or on the dashboard.`,
    );
    return 0;
  }
  if (sub === 'verify') {
    const a = parse(rest, { json: { type: 'boolean' } });
    const rep = verifyCapabilities(project, company, home);
    if (a.bool('json')) outJson(rep);
    else out(...(rep.ok ? ['all capabilities match the reviewed lock'] : verifyWarnings(rep)));
    return rep.ok ? 0 : 1;
  }
  if (sub === 'lock') {
    if (isAgentSession()) {
      err('deir cap lock records that a human reviewed the skills; run it from your own terminal.');
      return 3;
    }
    const lock = lockCapabilities(project, company, home);
    const skills = Object.values(lock.capabilities).reduce((n, e) => n + e.skills.length, 0);
    out(`locked ${Object.keys(lock.capabilities).length} capabilities (${skills} skills)`);
    return 0;
  }
  if (sub === 'on' || sub === 'off') {
    const cap = parse(rest, {}).positionals[0];
    const def = cap ? loadCapabilities(project, company, home).get(cap) : undefined;
    if (!cap || !def?.optional) {
      const optional = [...loadCapabilities(project, company, home).values()].filter((d) => d.optional).map((d) => d.id);
      throw new UsageError(`usage: deir cap ${sub} <capability> (optional capabilities: ${optional.join(', ') || 'none'})`);
    }
    if (isAgentSession()) {
      err(`deir cap ${sub} changes which skills the agents use; run it from your own terminal.`);
      return 3;
    }
    const current = new Set(project.optional_capabilities ?? []);
    if (sub === 'on') current.add(cap);
    else current.delete(cap);
    project.optional_capabilities = [...current].sort();
    if (!project.optional_capabilities.length) delete project.optional_capabilities;
    saveProject(project);
    // Turning it on is the human's review of its pinned skills; nothing else in the lock changes.
    if (sub === 'on') lockCapabilities(project, company, home, cap);
    renderRuntimes(renderContext(ctx), project.runtimes);
    out(
      sub === 'on'
        ? `${cap} is on for ${project.id}. Install its skills with "deir skills install --yes"; "deir sync" then lists them in the agents.`
        : `${cap} is off for ${project.id}. Its skill folders stay in .claude/skills until you delete them.`,
    );
    return 0;
  }
  throw new UsageError('usage: deir cap list|add|swap|add-skill|verify|lock|on|off');
}
