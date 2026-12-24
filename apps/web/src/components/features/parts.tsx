// Pieces the Work page and one item's page share: where an item is on its way (the steps of its lane), its
// state in a badge, the criteria pips, what it waits for, where it was started, and an agent's coloured mark.
import { SquareTerminal } from 'lucide-react';
import { AgentIcon, useDepartmentColour } from '../agents/AgentCard';
import { OnlineDot } from '../presence/OnlineDot';
import { Badge } from '../ui/badge';
import { cn } from '../../lib/cn';
import { relativeTime } from '../../lib/format';
import { formatNumber, t, tp } from '../../lib/i18n';
import { paths } from '../../lib/paths';
import type { FeatureListRow } from './api';

/**
 * The steps of the way from the request to the end, as the page draws them. Features (the full and fast
 * lanes) and fixes go plan, tests, build, review, checks, merge, each in its own words; docs and design
 * changes run shorter lanes with steps of their own.
 */
export const STEPS = ['plan', 'tests', 'build', 'review', 'checks', 'merge'] as const;
export type Step = (typeof STEPS)[number] | 'brief' | 'writing' | 'research' | 'spec' | 'design' | 'critique';

type Laned = Pick<FeatureListRow, 'lane'>;

const DOCS_STEPS: readonly Step[] = ['brief', 'writing', 'review', 'checks', 'merge'];
const DESIGN_STEPS: readonly Step[] = ['brief', 'research', 'spec', 'design', 'critique'];

/** The steps an item goes through, from its lane. */
export function stepsOf(f: Laned): readonly Step[] {
  return f.lane === 'docs' ? DOCS_STEPS : f.lane === 'design' ? DESIGN_STEPS : STEPS;
}

/** The step of a lane stage. The build is "tests" while QA still writes a failing test for some criterion. */
export function stepOf(f: Pick<FeatureListRow, 'stage' | 'state' | 'criteria' | 'lane'>): Step {
  const steps = stepsOf(f);
  if (f.state === 'done') return steps[steps.length - 1]!;
  if (f.lane === 'design') {
    if (f.stage === 'research' || f.stage === 'spec' || f.stage === 'design') return f.stage;
    return f.stage === 'design-review' ? 'critique' : 'brief';
  }
  if (f.lane === 'docs') {
    if (f.stage === 'docs') return 'writing';
    if (f.stage === 'review' || f.stage === 'merge') return f.stage;
    return f.stage === 'dod' ? 'checks' : 'brief';
  }
  switch (f.stage) {
    case 'build':
      return f.criteria.total && f.criteria.untested ? 'tests' : 'build';
    case 'review':
    case 'qa':
      return 'review';
    case 'security':
    case 'docs':
    case 'dod':
      return 'checks';
    case 'merge':
      return 'merge';
    default:
      return 'plan';
  }
}

/** A step in the words of the item's lane: a fix is reproduced, gets a failing test, then the fix. */
export function stepLabel(s: Step, f: Laned): string {
  const fix = f.lane === 'fix';
  switch (s) {
    case 'plan':
      return fix ? t('Reproduce') : t('Plan');
    case 'tests':
      return fix ? t('Failing test') : t('Tests');
    case 'build':
      return fix ? t('Fix') : t('Build');
    case 'review':
      return t('Review');
    case 'checks':
      return t('Final checks');
    case 'merge':
      return t('Your merge');
    case 'brief':
      return t('Brief');
    case 'writing':
      return t('Writing');
    case 'research':
      return t('Research');
    case 'spec':
      return t('Spec');
    case 'design':
      return t('Design');
    case 'critique':
      return t('Critique');
  }
}

/** Which of the three lists an item is in. */
export type Group = 'you' | 'building' | 'done';

/** Waits for the person: the criteria and plan, the design, or a decision after the runner stopped. */
export function groupOf(f: FeatureListRow): Group {
  if (f.state === 'done') return 'done';
  if (f.stopped || f.waiting.length) return 'you';
  return 'building';
}

const isStart = (k: string) => k === 'G1' || k === 'G2';

/** The item's state in a word or two. */
export function StateBadge({ f, step }: { f: FeatureListRow; step?: Step }) {
  if (f.state === 'done') return <Badge tone="done">{t('Done')}</Badge>;
  if (f.stopped) return <Badge tone="danger">{t('Stopped')}</Badge>;
  if (f.waiting.some((w) => isStart(w.kind))) return <Badge tone="waiting">{t('Draft ready')}</Badge>;
  if (f.waiting.some((w) => w.kind === 'GD')) return <Badge tone="waiting">{t('Gate GD · Design')}</Badge>;
  if (f.laptop && !f.laptop.online) return <Badge>{t('Paused')}</Badge>;
  return (
    <Badge tone="live" dot>
      {stepLabel(step ?? stepOf(f), f)}
    </Badge>
  );
}

/** "AC-5, AC-6 and AC-7": a short list of criterion ids, in the reader's language. */
function idList(ids: string[]): string {
  if (ids.length < 2) return ids[0] ?? '';
  return t('{list} and {last}', { list: ids.slice(0, -1).join(t(', ')), last: ids[ids.length - 1]! });
}

/** What the item waits for, in a few words. */
export function waitsFor(f: FeatureListRow, step: Step = stepOf(f)): string {
  if (f.state === 'done') return '';
  if (f.stopped) return f.criteria.failing.length ? t('Three rounds failed on {ids}', { ids: idList(f.criteria.failing) }) : t('Your decision');
  if (f.waiting.some((w) => isStart(w.kind))) return f.lane === 'fix' ? t('Your approval of the fix plan') : f.lane === 'design' ? t('Your approval of the spec') : t('Your approval of the criteria and the plan');
  if (f.waiting.some((w) => w.kind === 'GD')) return t('Your approval of the design');
  if (f.laptop && !f.laptop.online) return t('{laptop} to come back online', { laptop: f.laptop.name });
  switch (step) {
    case 'plan':
      return f.criteria.total ? t('The plan') : t('The criteria');
    case 'tests':
      return f.lane === 'fix' ? t('A test that fails on the bug') : t('A failing test for each criterion');
    case 'build': {
      const open = f.criteria.open;
      if (!open.length) return t('The code review and QA');
      return open.length <= 3 ? t('{ids} to pass', { ids: idList(open) }) : tp(open.length, '{n} criterion to pass', '{n} criteria to pass');
    }
    case 'review':
      return t('The code review and QA');
    case 'checks':
      return t('The final checks');
    case 'merge':
      return t('Your merge');
    case 'brief':
      return t('The brief');
    case 'writing':
      return t('The changed docs');
    case 'research':
      return t('The research');
    case 'spec':
      return t('The spec');
    case 'design':
      return t('The design');
    case 'critique':
      return t('The design critique');
  }
}

/** One pip per criterion: passed, sent back, or not there yet; the count in words above. */
export function CriteriaPips({ c, wide }: { c: FeatureListRow['criteria']; wide?: boolean }) {
  if (!c.total) return <span className="text-[13px] text-muted">{t('Not written yet')}</span>;
  const failing = new Set(c.failing);
  const passedOrder = c.total - c.open.length;
  return (
    <span className={cn('flex min-w-0 flex-col gap-1.5', wide ? 'w-full' : 'w-[104px]')}>
      <span className="whitespace-nowrap text-[13px]">{t('{n} of {total}', { n: formatNumber(c.passed), total: formatNumber(c.total) })}</span>
      <span aria-hidden="true" className="flex gap-0.5">
        {Array.from({ length: c.total }, (_, i) => (
          <span key={i} className={cn('h-1 flex-1 rounded-full', i < passedOrder ? 'bg-malachite' : i < passedOrder + failing.size ? 'bg-ochre' : 'bg-line-strong')} />
        ))}
      </span>
    </span>
  );
}

/** Quiet: where the item was started, when that is known. */
export function Origin({ origin, short }: { origin: FeatureListRow['origin']; short?: boolean }) {
  if (origin !== 'claude_code') return null;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <SquareTerminal size={13} aria-hidden="true" />
      {short ? 'Claude Code' : t('from Claude Code')}
    </span>
  );
}

/** Server mode: the laptop an item runs on, with its online dot. */
export function LaptopName({ laptop, since }: { laptop: NonNullable<FeatureListRow['laptop']>; since?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <OnlineDot online={laptop.online} />
        <bdi>{laptop.name}</bdi>
      </span>
      {since && !laptop.online && laptop.last_seen_at ? <span className="text-muted">{t('offline, last seen {time}', { time: relativeTime(laptop.last_seen_at) })}</span> : null}
    </span>
  );
}

/** The department that colours an agent's icon, as on the Team page. */
const DEPARTMENT: Record<string, string> = { 'chief-of-staff': 'leadership', 'product-manager': 'product', researcher: 'product', 'ui-designer': 'design', 'design-critic': 'design' };

export function AgentMark({ role, size = 28 }: { role: string; size?: number }) {
  const colour = useDepartmentColour();
  return <AgentIcon role={role} colour={colour(DEPARTMENT[role] ?? 'engineering', 0)} size={size} />;
}

/** "Northwind / willow-studio" where the organization's name gives way first, never the project's. */
export function WhereName({ f }: { f: Pick<FeatureListRow, 'org_name' | 'project'> }) {
  return (
    <span className="flex min-w-0 items-center">
      {f.org_name ? (
        <>
          <bdi className="min-w-0 truncate">{f.org_name}</bdi>
          <span className="flex-none px-1">/</span>
        </>
      ) : null}
      <bdi className="flex-none">{f.project}</bdi>
    </span>
  );
}

/** "Northwind / willow-studio", or the project alone when standalone. */
export function whereOf(f: Pick<FeatureListRow, 'org_name' | 'project'>): string {
  return f.org_name ? `${f.org_name} / ${f.project}` : f.project;
}

/** The page of one item on the Work page. */
export function featurePath(f: Pick<FeatureListRow, 'org' | 'project' | 'slug'>): string {
  return paths.workItem(f.org, f.project, f.slug);
}
