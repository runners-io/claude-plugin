/** The longest (ms) a finished pull request goes between two looks, before rate pressure stretches it. */
export const FINISHED_MAX_MS: number;
/** How often (ms) a watched base branch is read while one of its PRs is busy. */
export const BASE_EVERY_MS: number;
/** How often (ms) a watched base branch is read once all its PRs have settled. */
export const BASE_IDLE_MS: number;

/** The fields of a workflow run that the base verdict reads. */
export interface BaseRun {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at?: string;
  readonly updated_at?: string;
}

/** Each workflow's newest completed, counted run. */
export function latestPerWorkflow<T extends BaseRun>(runs: readonly T[]): T[];
/** Which workflows are red now, and the GitHub time of the newest result that decided it. */
export function baseVerdict(runs: readonly BaseRun[]): { red: boolean; failing: string[]; at: string | null };
