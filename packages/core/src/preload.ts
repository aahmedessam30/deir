// The skills an agent loads from the start (Claude Code's `skills:` field in its agent file): one skill per
// capability in turn, optional capabilities that are on first, at most MAX_PRELOADED_SKILLS. The renderer
// lists the ready ones; the dashboard also shows the ones that load once they are installed.
import { memberId, type ResolvedCapability } from './capabilities.js';
import { repoSkillsFor, type RepoScan } from './repo-skills.js';
import { skillNames, type InstallRecord } from './skills-install.js';
import type { AgentDef, CapabilityLock, Project } from './types.js';

/** Most skills preloaded into one agent: each one's full text is loaded every time the agent starts. */
export const MAX_PRELOADED_SKILLS = 3;

/** What the choice reads: the project's resolved capabilities, the lock, the repo's skills and the installed ones. */
export interface PreloadSource {
  project: Project;
  capabilities: ResolvedCapability[];
  lock: CapabilityLock;
  repo?: RepoScan;
  /** Installed records, with only the skill folders still on disk. */
  installed?: InstallRecord[];
}

/** One skill an agent loads from the start. */
export interface PreloadEntry {
  name: string;
  capability: string;
  /** The catalog source, or undefined for the repo's own skill. */
  source?: string;
  /** The pinned commit (the installed one when installed). */
  ref?: string;
  /** In .claude/skills and allowed now; otherwise it loads once installed. */
  ready: boolean;
}

/**
 * The skills to preload into an agent: only folders that are in .claude/skills now and allowed here (the
 * repo's own skills, or catalog skills Deir installed whose review is approved). With `pending`, skills that
 * would load once installed are kept too (ready: false); rejected skills, and ones the scan stopped that no
 * person allowed in, never are.
 */
export function preloadPlan(agent: Pick<AgentDef, 'capabilities'>, src: PreloadSource, opts: { pending?: boolean } = {}): PreloadEntry[] {
  const on = new Set(src.capabilities.filter((c) => c.optional).map((c) => c.id));
  const caps = [...agent.capabilities.filter((c) => on.has(c)), ...agent.capabilities.filter((c) => !on.has(c))];
  const perCap: PreloadEntry[][] = [];
  for (const cap of caps) {
    const r = src.capabilities.find((c) => c.id === cap);
    if (!r) continue;
    const own = src.repo ? repoSkillsFor(src.project, src.repo, cap) : [];
    if (own.length) {
      const present = (n: string) => !!src.repo?.skills.some((s) => s.kind === 'skill' && s.name === n && s.path.startsWith('.claude/skills/'));
      perCap.push(own.map((name) => ({ name, capability: cap, ready: present(name) })).filter((e) => e.ready || opts.pending));
      continue;
    }
    const locked = src.lock.capabilities[cap]?.skills ?? [];
    const list: PreloadEntry[] = [];
    for (const m of r.binding.skills) {
      const l = locked.find((x) => memberId(x) === memberId(m) && (x.ref ?? '') === (m.ref ?? '') && (x.path ?? '') === (m.path ?? ''));
      if (l && (l.review === 'rejected' || l.scan.status === 'flagged')) continue;
      const rec = src.installed?.find((i) => i.id === memberId(m));
      const base = { capability: cap, ...(m.source ? { source: m.source } : {}) };
      if (l?.review === 'approved') {
        // A skill the scan flagged is installed only when a person allowed it, so it loads like the others.
        for (const s of rec?.skills ?? []) list.push({ ...base, name: s.name, ref: rec?.commit || m.ref, ready: true });
      }
      if (!opts.pending) continue;
      const wanted = skillNames(m.skill);
      for (const name of wanted.length ? wanted : rec?.skills.map((s) => s.name) ?? [m.skill]) {
        if (!list.some((e) => e.name === name)) list.push({ ...base, name, ...(m.ref && m.ref !== 'to-pin' ? { ref: m.ref } : {}), ready: false });
      }
    }
    perCap.push(list);
  }
  const out: PreloadEntry[] = [];
  for (let round = 0; out.length < MAX_PRELOADED_SKILLS && perCap.some((l) => l.length > round); round++) {
    for (const list of perCap) {
      const e = list[round];
      if (e && !out.some((o) => o.name === e.name) && out.length < MAX_PRELOADED_SKILLS) out.push(e);
    }
  }
  return out;
}
