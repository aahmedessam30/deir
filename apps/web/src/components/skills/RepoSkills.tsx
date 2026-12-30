// On the Skills page: the repo's own skills, commands and agents. Where one covers a capability, the agents read it
// first, and Deir offers only its essential skills beside it.
import { formatNumber, t, tp } from '../../lib/i18n';
import type { SkillsProject } from '../work/api';
import { Badge } from '../ui/badge';
import { Card, CardHeader } from '../ui/card';

export function RepoSkills({ project }: { project: SkillsProject }) {
  const repo = project.repo;
  if (!repo || !repo.skills.length) return null;
  const covered = Object.entries(repo.covers).filter(([cap]) => repo.skill_sources[cap] !== 'catalog');
  const tools = [repo.tools.speckit ? 'Spec Kit' : '', repo.tools.constitution ? t('a constitution') : '', repo.tools.agents_md ? 'AGENTS.md' : '', repo.tools.claude_md ? 'CLAUDE.md' : ''].filter(Boolean);
  const kept = tp(repo.skills.length, '{n} skill, command or agent the team keeps in the repo', '{n} skills, commands and agents the team keeps in the repo');
  return (
    <Card>
      <CardHeader
        title={t('From this repo')}
        note={`${tools.length ? t('{kept}, plus {tools}.', { kept, tools: tools.join(t(', ')) }) : t('{kept}.', { kept })} ${t('Agents read them first, and Deir’s skills beside them.')}`}
      />
      {covered.length ? (
        <div className="flex flex-wrap gap-2">
          {covered.map(([cap, names]) => (
            <Badge key={cap} tone="done" title={names.join(', ')}>
              {t("{capability}: {n} of the repo's", { capability: cap, n: formatNumber(names.length) })}
            </Badge>
          ))}
        </div>
      ) : null}
      <div className="max-h-[360px] overflow-auto rounded-lg border border-line" tabIndex={0} aria-label={t("The repo's own skills")}>
        <table className="w-full border-collapse text-[13px]">
          <thead className="sticky top-0 bg-surface">
            <tr className="text-start text-xs text-muted">
              <th className="px-3 py-2 text-start font-semibold">{t('Name')}</th>
              <th className="px-3 py-2 text-start font-semibold">{t('Kind')}</th>
              <th className="px-3 py-2 text-start font-semibold">{t('Does the job of')}</th>
              <th className="px-3 py-2 text-start font-semibold">{t('Shared')}</th>
            </tr>
          </thead>
          <tbody>
            {repo.skills.map((s) => (
              <tr key={s.path} className="border-t border-line align-top">
                <td className="px-3 py-2">
                  <div dir="ltr" className="text-start font-mono">
                    {s.name}
                  </div>
                  {s.description ? <div className="line-clamp-2 text-xs text-muted">{s.description}</div> : null}
                </td>
                <td className="px-3 py-2">{s.flow ? t('{kind}, {flow} flow', { kind: t(s.kind), flow: s.flow === 'fix' ? t('issue') : t('feature') }) : t(s.kind)}</td>
                <td className="px-3 py-2">{s.capability ? <bdi dir="ltr">{s.capability}</bdi> : <span className="text-muted">{s.conventions ? t('project conventions') : s.flow ? t('a flow') : t('no area: on call')}</span>}</td>
                <td className="px-3 py-2">{s.tracked ? t('in git') : <span className="text-muted">{t('this clone only')}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 text-xs text-muted">
        {t('To use only Deir’s skills for a capability, set it to catalog under {key} in {file}, or to repo for only the project’s, then run {command}.')
          .split(/(\{key\}|\{file\}|\{command\})/)
          .map((part, i) =>
            part === '{key}' ? (
              <code key={i}>skill_sources</code>
            ) : part === '{file}' ? (
              <code key={i} dir="ltr">
                .deir/project.yaml
              </code>
            ) : part === '{command}' ? (
              <code key={i} dir="ltr">
                deir sync
              </code>
            ) : (
              part
            ),
          )}{' '}
        {t("Choosing between the repo's flows and Deir's is on the project page.")}
      </p>
    </Card>
  );
}
