import { repoOfRemote } from "../../lib/github-names.mjs";
import { findProgram } from "../../lib/programs.mjs";
import { readsGitHubCom } from "../../lib/proxy.mjs";
import { run } from "../../lib/run.mjs";

/** What the session's folder says it works on: the repository, the branch and what it has pushed. */
export interface GitScope {
  /** `owner/name` on GitHub, or null when origin is not a GitHub remote, or not on the GitHub host the plugin reads. */
  readonly repo: string | null;
  /** The checked-out branch, or null when HEAD is detached or there is no repo. */
  readonly branch: string | null;
  /**
   * The commit `refs/remotes/origin/<branch>` names in this clone, or null when there is none. Read from the clone,
   * never from GitHub. A change means the session pushed (cadence.ts OWN_PUSH_FAST_MS). Absent where a scope is not
   * read from git.
   */
  readonly pushed?: string | null;
  /**
   * `owner/name` of the clone's `upstream` remote, when it is a GitHub repository other than origin: by convention the
   * repository a fork was forked from, where the fork's pull requests live (forks.ts). Absent otherwise.
   */
  readonly upstream?: string | null;
}

/** How long (ms) one git command may take before it is given up on. */
const GIT_TIMEOUT_MS = 5000;

/** `owner/name` for a github.com remote, else null (lib/github-names.mjs). */
export const parseGitHubRemote: (url: string) => string | null = repoOfRemote;

async function git(dir: string, args: string[]): Promise<string | null> {
  // Looked up at every call, so a git installed mid-session is found without a restart. No git reads as a failed git.
  const program = findProgram("git");
  if (!program) return null;
  const outcome = await run(program, ["-C", dir, ...args], { timeoutMs: GIT_TIMEOUT_MS });
  return outcome.ok ? outcome.stdout.trim() : null;
}

/**
 * Reads the folder's repository, branch and pushed commit. A remote names a repository only when it is on the GitHub
 * host the plugin reads (`env`, lib/proxy.mjs readsGitHubCom): asked of another server, `owner/name` is somebody
 * else's repository, and its answer would be reported as this one's.
 */
export async function readGitScope(
  dir: string,
  env: Record<string, string | undefined> = process.env,
): Promise<GitScope> {
  const [remote, branch, upstreamUrl] = await Promise.all([
    git(dir, ["remote", "get-url", "origin"]),
    git(dir, ["branch", "--show-current"]),
    git(dir, ["remote", "get-url", "upstream"]),
  ]);
  const here = readsGitHubCom(env);
  const repo = here && remote ? parseGitHubRemote(remote) : null;
  const upstream = here && upstreamUrl ? parseGitHubRemote(upstreamUrl) : null;
  // A branch name git itself gave, after `refs/remotes/origin/`, so it cannot be read as an option; no shell runs.
  const pushed = branch ? await git(dir, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]) : null;
  return {
    repo,
    branch: branch ? branch : null,
    pushed: pushed && /^[0-9a-f]{40}$/.test(pushed) ? pushed : null,
    ...(repo && upstream && upstream.toLowerCase() !== repo.toLowerCase() ? { upstream } : {}),
  };
}

/**
 * A branch name as GitHub gives a pull request's head, safe to put after `refs/remotes/origin/` as one argv entry: no
 * space or control character, none of git's glob characters (so a pattern matches only its own ref, or refs below it),
 * no `..`, no leading or trailing slash. git's own rules refuse all of these in a ref name, so nothing real is lost.
 */
function safeBranch(b: string): boolean {
  if (b.length === 0 || b.length > 255 || b.startsWith("/") || b.endsWith("/") || b.includes("..")) return false;
  for (const c of b) {
    const code = c.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || "*?[\\^~:".includes(c) || /\s/.test(c)) return false;
  }
  return true;
}

/**
 * The commit `refs/remotes/origin/<b>` names in this clone for each of `branches`, null for a branch with no such
 * ref. One `git for-each-ref`, never a GitHub request. Worktrees of a clone share `refs/remotes`, so a push from any
 * of them moves the ref here. Returns null when git did not answer, which is no reading at all.
 */
export async function readPushed(dir: string, branches: readonly string[]): Promise<Map<string, string | null> | null> {
  const wanted = [...new Set(branches)].filter(safeBranch);
  const out = new Map<string, string | null>(wanted.map((b) => [b, null]));
  if (wanted.length === 0) return out;
  // A pattern also matches refs below it (origin/feat matches origin/feat/x), so the answer is filtered to exact names.
  const listed = await git(dir, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    ...wanted.map((b) => `refs/remotes/origin/${b}`),
  ]);
  if (listed === null) return null;
  for (const line of listed.split("\n")) {
    const m = /^([0-9a-f]{40}) refs\/remotes\/origin\/(.+)$/.exec(line);
    if (m && out.has(m[2])) out.set(m[2], m[1]);
  }
  return out;
}

/**
 * Whether a commit is this work tree's HEAD or behind it. A new PR head that is not is `pr.head_moved`. Ancestry is
 * asked, not presence: worktrees share one object store, so another worktree's commit is already present here.
 * Returns null when this is not a work tree or the sha is not a sha.
 */
export async function inOwnHistory(dir: string, sha: string): Promise<boolean | null> {
  if (!/^[0-9a-f]{40}$/.test(sha)) return null;
  const inside = await git(dir, ["rev-parse", "--is-inside-work-tree"]);
  if (inside !== "true") return null;
  return (await git(dir, ["merge-base", "--is-ancestor", sha, "HEAD"])) !== null;
}
