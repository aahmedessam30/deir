// What a finished install of skills came to, without any drawing: the message and its colour follow from this.

export interface FinishedInstall {
  mode: 'branch' | 'local';
  status: 'running' | 'done' | 'failed';
  installed: string[];
  branch: string | null;
  pushed: boolean;
  pr_url: string | null;
  compare_url: string | null;
}

export type InstallOutcome = 'failed' | 'installed' | 'pull-request' | 'pushed' | 'not-pushed' | 'nothing-new';

export function installOutcome(job: FinishedInstall): InstallOutcome {
  if (job.status === 'failed') return 'failed';
  if (job.mode === 'local') return 'installed';
  if (!job.branch) return 'nothing-new';
  if (!job.pushed) return 'not-pushed';
  return job.pr_url ? 'pull-request' : 'pushed';
}
