// One readable line for each kind of project event (core's events.jsonl), for activity lists.
import { t } from '../../lib/i18n';
import { heavyWhat, staffText } from '../../lib/event-words';
import type { ActivityEvent } from './api';
import { asText, roleLabel } from '../../lib/labels';


/** Who did it, for the bold part of an activity line. */
export function eventActor(e: Pick<ActivityEvent, 'actor' | 'actor_name'>): string {
  if (e.actor_name) return e.actor_name;
  const a = e.actor ?? '';
  if (!a || a === 'deir') return 'Deir';
  if (a.startsWith('human:')) return a === 'human:dashboard' || a.startsWith('human:dashboard:') ? t('You, on the dashboard') : a === 'human:chat' ? t('You, in chat') : t('You');
  return roleLabel(a);
}

/** What happened, after the actor: "handed Contact form to backend builder". */
export function eventText(e: ActivityEvent): string {
  const d = e.data ?? {};
  const item = e.feature_title ?? e.feature ?? t('a work item');
  switch (e.type) {
    case 'feature.created':
      return t('opened {item} in the {lane} lane', { item: asText(d.title) || item, lane: asText(d.lane) || 'full' });
    case 'feature.reclassified':
      return t('moved {item} to the {lane} lane', { item, lane: asText(d.lane) });
    case 'handoff': {
      const to = asText(d.to);
      const status = asText(d.status);
      const note = asText(d.note);
      if (status === 'blocked') return note ? t('stopped on {item}: {note}', { item, note }) : t('stopped on {item}', { item });
      if (status === 'failed') return note ? t('failed on {item}: {note}', { item, note }) : t('failed on {item}', { item });
      return to === 'human' ? t('handed {item} to you for the merge', { item }) : t('handed {item} to {role}', { item, role: roleLabel(to) });
    }
    case 'approval.requested':
      return t('asked you to decide: {title}', { title: asText(d.title) || asText(d.kind) });
    case 'approval.withdrawn':
      return t('withdrew {kind} {id}: the item started again', { kind: asText(d.kind), id: asText(d.id) });
    case 'approval.decided': {
      const decision = asText(d.decision);
      const vars = { kind: asText(d.kind), id: asText(d.id) };
      const text = decision === 'approved' ? t('approved {kind} {id}', vars) : t('sent back {kind} {id}', vars);
      return `${text}${asText(d.note) ? `: “${asText(d.note)}”` : ''}`;
    }
    case 'file.write':
      return t('wrote {file}', { file: asText(d.file) });
    case 'file.read':
      return t('read {file}', { file: asText(d.file) });
    case 'capability.swapped':
      return t('proposed {skills} for {capability}', { skills: Array.isArray(d.skills) ? (d.skills as unknown[]).map(asText).join(' + ') : t('new skills'), capability: asText(d.capability) });
    case 'gate.result':
      return d.ok === true ? t('ran the Definition of Done on {item}: passed', { item }) : t('ran the Definition of Done on {item}: not yet', { item });
    case 'release.created':
      return t('created release {version}', { version: asText(d.version) });
    case 'release.feature_added':
      return t('added {item} to release {version}', { item, version: asText(d.version) });
    case 'release.shipped':
      return t('shipped release {version}', { version: asText(d.version) });
    case 'release.marketing_requested':
      return t('asked for launch notes for {version}', { version: asText(d.version) });
    case 'agent.started':
      return t('started on {item}', { item });
    case 'agent.stopped':
      return d.status === 'failed' ? t('stopped before finishing {item}', { item }) : t('finished a turn on {item}', { item });
    case 'stack.detected':
      return t('detected the stack from the code');
    case 'stack.proposed':
      return t('proposed a stack for your approval');
    case 'stack.approved':
    case 'stack.set':
      return t('set the stack');
    case 'project.init':
      return t('set up this project');
    case 'project.reinit':
      return t('set this project up again');
    case 'project.move':
      return t('moved this project');
    case 'project.staff_changed':
      return staffText(d);
    case 'session.started':
      return t('started a session');
    case 'heavy.taken':
      return t('took the heavy lock to run {what}', { what: heavyWhat(asText(d.kind)) });
    case 'heavy.released':
      return d.auto === true ? t('the heavy lock freed itself') : t('released the heavy lock');
    default:
      return t('recorded an event');
  }
}

/** Whether an event is something waiting on the human. */
export function eventWaits(e: ActivityEvent): boolean {
  return e.type === 'approval.requested' || (e.type === 'handoff' && asText(e.data?.to) === 'human');
}
