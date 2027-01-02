// deir design allow: the owner lets this project go over one of the limits for text sizes, with a written reason.
import { allowTypeLimit, loadContext, loadDesignRules, TYPE_LIMITS, type TypeLimit } from '@deir/core';
import { err, isAgentSession, out, parse, UsageError } from '../args.js';

const USAGE = `usage: deir design allow [<${TYPE_LIMITS.join('|')}> --reason "<why>" | <limit> --undo]`;

export function designCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  if (sub !== 'allow') throw new UsageError(USAGE);
  const a = parse(rest, { reason: { type: 'string' }, undo: { type: 'boolean' } });
  const { project } = loadContext();
  const limit = a.positionals[0];
  if (!limit) {
    const allowed = Object.entries(project.type_limits_allowed ?? {});
    out(...(allowed.length ? allowed.map(([l, x]) => `${l}: allowed since ${x.at.slice(0, 10)}. ${x.reason}`) : ['No exception: every limit for text sizes holds here.']));
    return 0;
  }
  const reason = a.str('reason')?.trim();
  if (!TYPE_LIMITS.includes(limit as TypeLimit) || Boolean(reason) === a.bool('undo')) throw new UsageError(USAGE);
  if (isAgentSession()) {
    err('deir design allow is for the owner, not for an agent session. Correct the sizes, or ask them in the conversation; they run it in their own terminal.');
    return 3;
  }
  allowTypeLimit(project, limit as TypeLimit, reason ?? null, 'human:cli');
  const { heading, section, body, line, space } = loadDesignRules().type;
  const is = { heading: `${heading.desktop.latin} px on a desktop`, section: `${section * 100}% of the main heading`, body: `${body} px`, line: `${line.latin} for Latin and ${line.arabic} for Arabic`, space: `${space} times the space below` }[limit as TypeLimit];
  out(reason ? `${limit}: this project may go over the limit (${is}). Kept in .deir/project.yaml with the reason: ${reason}` : `${limit}: the limit holds here again (${is}).`);
  return 0;
}
