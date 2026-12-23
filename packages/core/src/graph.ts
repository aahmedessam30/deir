// The handoff graph of a feature: agents, files and gates as nodes; reads, writes and handoffs as
// edges. Planned edges come from the lane; observed edges come from the events the PostToolUse hook
// records. Status comes from status.json, approvals and the files on disk. Output: JSON or Mermaid.
import fs from 'node:fs';
import path from 'node:path';
import { projectPaths } from './paths.js';
import { listApprovals } from './approvals.js';
import { eventStore } from './events.js';
import { loadFeature } from './features.js';
import { applicableSteps, gateHolds, loadLane, stepAgents } from './pipelines.js';
import { asString } from './util/coerce.js';
import type { ProjectContext } from './project.js';
import { orgOf } from './company.js';

export interface GraphNode {
  id: string;
  type: 'agent' | 'file' | 'gate' | 'human';
  label: string;
  status: string;
  step?: string;
  role?: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: 'reads' | 'writes' | 'gate' | 'handoff';
  /** True when the edge was seen in events, not just planned by the lane. */
  observed: boolean;
}

export interface FeatureGraph {
  /** Organization id, or null for a standalone project. */
  company: string | null;
  project: string;
  feature: string;
  lane: string;
  stage: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

function gateStatus(ctx: ProjectContext, feature: string, gate: string, dodState?: string): string {
  if (gate === 'DoD') return dodState ?? 'waiting';
  const matching = listApprovals(ctx.project.root, { feature }).filter((a) => a.kind === gate);
  return matching[matching.length - 1]?.status ?? 'waiting';
}

/** Build the graph of one feature. */
export function buildGraph(ctx: ProjectContext, slug: string): FeatureGraph {
  const root = ctx.project.root;
  const status = loadFeature(root, slug);
  const lane = loadLane(status.lane);
  const dir = projectPaths(root).feature(slug);
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const edgeKey = new Set<string>();
  const addEdge = (from: string, to: string, kind: GraphEdge['kind'], observed: boolean) => {
    const k = `${from}>${to}>${kind}`;
    if (edgeKey.has(k)) {
      if (observed) {
        const e = edges.find((x) => `${x.from}>${x.to}>${x.kind}` === k);
        if (e) e.observed = true;
      }
      return;
    }
    edgeKey.add(k);
    edges.push({ from, to, kind, observed });
  };
  const fileNode = (f: string): string => {
    const id = `file:${f}`;
    if (!nodes.has(id)) nodes.set(id, { id, type: 'file', label: f, status: fs.existsSync(path.join(dir, f)) ? 'written' : 'missing' });
    return id;
  };

  // Which gate holds which step: the gate of the step it starts after, and the design's gate for the UI builders.
  const gates = new Map<string, string>();
  let previous: string | undefined;
  for (const step of applicableSteps(lane, ctx.project)) {
    let targets: string[] = [];
    if (step.check || step.role === 'human') {
      const id = step.role === 'human' ? 'human' : `gate:${step.id}`;
      nodes.set(id, {
        id,
        type: step.role === 'human' ? 'human' : 'gate',
        label: step.role === 'human' ? 'Human merge' : `${step.gate ?? step.id} (Definition of Done)`,
        status: step.role === 'human' ? (status.stage === 'merge' ? 'ready' : 'waiting') : gateStatus(ctx, slug, step.gate ?? 'DoD', status.gates.DoD),
        step: step.id,
      });
      targets = [id];
      for (const r of step.reads) addEdge(fileNode(r), id, 'reads', false);
    } else {
      for (const agent of stepAgents(step, ctx.project, ctx.company)) {
        const id = `agent:${agent.role}`;
        nodes.set(id, {
          id,
          type: 'agent',
          role: agent.role,
          label: `${agent.name} (${agent.role})`,
          status: status.agents[agent.role]?.status ?? 'waiting',
          step: step.id,
        });
        targets.push(id);
        for (const r of step.reads) addEdge(fileNode(r), id, 'reads', false);
        for (const w of step.writes) addEdge(id, fileNode(w), 'writes', false);
      }
    }
    // The plan and the design run beside each other, so the build waits for the gates of both.
    const holding = step.role === 'builders' ? [...gates.values()].filter((g) => g !== 'G1') : [gates.get(step.after ?? previous ?? '')];
    for (const gate of holding) {
      if (!gate) continue;
      for (const t of targets) if (gateHolds(gate, ctx.project, t.replace(/^agent:/, ''))) addEdge(`gate:${gate}`, t, 'gate', false);
    }
    previous = step.id;
    if (step.gate && !step.check) {
      const id = `gate:${step.gate}`;
      nodes.set(id, { id, type: 'gate', label: step.gate, status: gateStatus(ctx, slug, step.gate), step: step.id });
      for (const t of targets) addEdge(t, id, 'gate', false);
      gates.set(step.id, step.gate);
    }
  }

  for (const e of eventStore(root).list({ feature: slug })) {
    const file = asString(e.data?.file);
    if ((e.type === 'file.read' || e.type === 'file.write') && file && e.actor) {
      const agentId = `agent:${e.actor}`;
      if (!nodes.has(agentId)) nodes.set(agentId, { id: agentId, type: 'agent', role: e.actor, label: e.actor, status: status.agents[e.actor]?.status ?? 'active' });
      if (e.type === 'file.read') addEdge(fileNode(file), agentId, 'reads', true);
      else addEdge(agentId, fileNode(file), 'writes', true);
    } else if (e.type === 'handoff') {
      const from = asString(e.data?.from);
      const to = asString(e.data?.to);
      if (!from || !to) continue;
      for (const role of [from, to]) {
        const id = role === 'human' ? 'human' : `agent:${role}`;
        if (!nodes.has(id)) nodes.set(id, { id, type: role === 'human' ? 'human' : 'agent', role, label: role, status: status.agents[role]?.status ?? 'waiting' });
      }
      addEdge(`agent:${from}`, to === 'human' ? 'human' : `agent:${to}`, 'handoff', true);
    }
  }

  return { company: orgOf(ctx.company), project: ctx.project.id, feature: slug, lane: lane.name, stage: status.stage, nodes: [...nodes.values()], edges };
}

const CLASS: Record<string, string> = {
  done: 'done', approved: 'done', pass: 'done', written: 'done',
  working: 'running', ready: 'running', active: 'running',
  failed: 'failed', rejected: 'failed', fail: 'failed', blocked: 'failed',
  pending: 'gate', missing: 'missing',
};

/** Render a graph as a Mermaid flowchart. */
export function toMermaid(g: FeatureGraph): string {
  const safe = (id: string) => id.replace(/[^a-zA-Z0-9_]/g, '_');
  const out = ['flowchart LR'];
  for (const n of g.nodes) {
    const text = `${n.label}${n.type === 'agent' || n.type === 'gate' ? `<br/>${n.status}` : ''}`.replace(/"/g, "'");
    const shape = n.type === 'file' ? `[/"${text}"/]` : n.type === 'gate' ? `{"${text}"}` : n.type === 'human' ? `(["${text}"])` : `["${text}"]`;
    out.push(`  ${safe(n.id)}${shape}:::${CLASS[n.status] ?? 'waiting'}`);
  }
  for (const e of g.edges) {
    const arrow = e.kind === 'writes' ? '==>' : e.kind === 'handoff' ? '-.->' : '-->';
    out.push(`  ${safe(e.from)} ${arrow} ${safe(e.to)}`);
  }
  out.push(
    '  classDef done fill:#caecc8,stroke:#2e7d32;',
    '  classDef running fill:#cce3fd,stroke:#1565c0;',
    '  classDef failed fill:#f9bebe,stroke:#c62828;',
    '  classDef waiting fill:#eeeeee,stroke:#9e9e9e;',
    '  classDef missing fill:#ffffff,stroke:#bdbdbd,stroke-dasharray:4;',
    '  classDef gate fill:#f9dca4,stroke:#ef6c00;',
  );
  return out.join('\n');
}
