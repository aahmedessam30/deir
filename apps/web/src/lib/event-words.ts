// Words for events that two feeds share (the activity list and the office floor). Pure, no DOM.
import { t } from './i18n.js';
import { asText, roleLabel } from './labels.js';

const role = roleLabel;

const HEAVY_WHAT: Record<string, string> = {
  gate: 'the full gate',
  tests: 'the full test suite',
  build: 'a build',
  containers: 'containers',
  browser: 'browser tests',
};

/** The heavy step's kind in words ("the tests"). */
export function heavyWhat(kind: string): string {
  return t(HEAVY_WHAT[kind] ?? 'a heavy step');
}

/** "switched on the marketing team" / "took the designer off the project". */
export function staffText(d: Record<string, unknown>): string {
  const on = d.on;
  if (typeof d.department === 'string') {
    const department = role(d.department);
    return on === null ? t('reset the {department} team to the company default', { department }) : on === true ? t('switched on the {department} team', { department }) : t('switched off the {department} team', { department });
  }
  const r = role(asText(d.role));
  return on === true ? t('added the {role} to the project', { role: r }) : t('took the {role} off the project', { role: r });
}

