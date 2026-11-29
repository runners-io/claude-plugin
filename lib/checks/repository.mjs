// @ts-check
// Where the session is: a git repository, its origin on GitHub, its workflows, and whether it is a fork.
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { repoOfRemote } from "../github-names.mjs";
import { loginHost, USERS_COMMAND } from "../readiness/host.mjs";
import { FORK_LABEL, found, ready, unknown } from "../readiness/rows.mjs";

/** @typedef {import("./facts.mjs").Check} Check */
/** @typedef {import("./facts.mjs").Facts} Facts */

const NOT_GITHUB = /gitlab|bitbucket|gitea|codeberg|azure|visualstudio\.com|sourceforge|(^|\.)sr\.ht$/;

/**
 * The host a remote URL names, lower case, or null for a local path.
 *
 * @param {unknown} url
 * @returns {string | null}
 */
export function remoteHost(url) {
  const text = String(url ?? "").trim();
  const m =
    /^(?!file:)[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]+@)?([A-Za-z0-9.-]{2,253})(?::\d+)?(?:\/|$)/i.exec(text) ??
    /^(?:[^@/\s:]+@)?([A-Za-z0-9.-]{2,253}):(?!\/\/|\\)/.exec(text);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Whether a host that is not github.com is a GitHub Enterprise one the user has set up: gh is signed in to it, GH_HOST
 * names it, or the plugin already reads it. Never because the host's own name says so: the remote is text the
 * repository chose, and a stranger's clone must not make Claude offer a sign-in to a host it names.
 *
 * @param {string} host
 * @param {Facts} facts
 * @returns {boolean}
 */
function looksEnterprise(host, { env, ghHosts }) {
  if (NOT_GITHUB.test(host)) return false;
  return (
    Object.keys(ghHosts.hosts).includes(host) ||
    (env.GH_HOST ?? "").trim().toLowerCase() === host ||
    loginHost(env).toLowerCase() === host
  );
}

/** @type {Check} Whether the session's folder is in a git repository. */
export const inRepository = {
  id: "not_a_repo",
  label: "the session's folder is a git repository",
  needs: ["git_missing"],
  unmet: "not a git repository",
  run({ top }, label) {
    if (top?.ok) return ready("not_a_repo", label);
    if (top?.timedOut) return unknown("not_a_repo", label, "git did not answer in time");
    return found(
      "not_a_repo",
      label,
      "info",
      "this folder isn't a git repository, so there is no pull request to watch here; CI on request still works for a repository you name.",
      "Nothing to fix. The runners-io ci_status and subscribe tools take a repository and a pull request by name.",
    );
  },
};

/**
 * @type {Check} Whether origin is a github.com repository the plugin looks up. Its row is one of three when it is
 * not: on github.com while the plugin reads another host, on a GitHub Enterprise host, or not on GitHub at all.
 */
export const originOnGitHub = {
  id: "no_github_remote",
  label: "the repository's origin is on github.com",
  needs: ["git_missing", "not_a_repo"],
  unmet: ({ onGitHubCom }) => (onGitHubCom ? "the plugin is set to read another GitHub host" : "no github.com origin"),
  run(facts, label) {
    const { repo, onGitHubCom, origin, hostSaid } = facts;
    if (repo) return ready("no_github_remote", label);
    if (onGitHubCom) {
      return found(
        "host_mismatch",
        "the repository's origin is on the GitHub host the plugin reads",
        "degrades",
        `this repository is on github.com, but the plugin is set to read ${hostSaid} (RUNNERS_IO_GITHUB_API), so its pull requests are not looked up: a repository is only ever asked of its own host.`,
        "Nothing to install. To watch this repository, the user starts Claude Code without `RUNNERS_IO_GITHUB_API` in its environment, so that the plugin reads github.com. " +
          `While the variable is set, the plugin reads ${hostSaid} and nothing else: a repository and pull request there are named to the runners-io subscribe and ci_status tools. ` +
          "Never suggest pointing the variable at another address.",
        { once: true },
      );
    }
    const originHost = origin?.ok ? remoteHost(origin.stdout) : null;
    if (originHost && looksEnterprise(originHost, facts)) {
      return found(
        "enterprise_host",
        label,
        "degrades",
        `this repository is on GitHub Enterprise (${originHost}), where the plugin doesn't find your branch's pull request by itself.`,
        `Offer to set it up, asking first: the user sets \`RUNNERS_IO_GITHUB_API\` to the server's https API address (usually https://${originHost}/api/v3) ` +
          `in the environment Claude Code starts from, and signs gh in to it, which ${USERS_COMMAND}: \`! gh auth login --hostname ${originHost} --web\`. ` +
          "Say plainly that the branch's pull request is still not found automatically there: name the repository and pull request to the runners-io subscribe and ci_status tools.",
      );
    }
    return found(
      "no_github_remote",
      label,
      "info",
      origin?.ok
        ? "this repository's origin isn't on GitHub, and the plugin reads GitHub Actions only."
        : "this repository has no origin remote, so there is no GitHub repository to watch here yet.",
      "Nothing to fix. The plugin reads CI from GitHub Actions and from nowhere else; once the repository has a github.com origin it is watched without a restart.",
    );
  },
};

/** @type {Check} Whether the repository has a workflow file, so that there is CI to watch. */
export const hasWorkflows = {
  id: "no_workflows",
  label: "the repository has GitHub Actions workflows",
  needs: ["git_missing", "not_a_repo", "no_github_remote"],
  run({ top }, label) {
    let workflows = 0;
    try {
      workflows = readdirSync(join(top?.stdout ?? "", ".github", "workflows")).filter((f) =>
        /\.ya?ml$/i.test(f),
      ).length;
    } catch {
      // No workflows folder: the count stays zero.
    }
    if (workflows) return ready("no_workflows", label);
    return found(
      "no_workflows",
      label,
      "info",
      "this repository has no GitHub Actions workflows (.github/workflows), so there is no CI to watch here yet.",
      "Nothing to fix. Once a workflow file is pushed, its runs on a pull request are reported as they finish.",
    );
  },
};

/**
 * @type {Check} A fork is nothing to tell the user about: the channel looks for the branch's pull request on the
 * repository the clone was forked from first (channel/src/forks.ts). The doctor says that it does, and why.
 */
export const forkIsFound = {
  id: "fork",
  label: FORK_LABEL,
  needs: ["git_missing", "not_a_repo", "no_github_remote"],
  run({ upstream, repo }, label) {
    const parent = upstream?.ok ? repoOfRemote(upstream.stdout) : null;
    if (!(parent && parent.toLowerCase() !== (repo ?? "").toLowerCase())) return ready("fork", label);
    return {
      ...ready("fork", label),
      why: "this clone has an upstream remote on GitHub: the branch's pull request is looked for there first, then in the clone's own repository",
    };
  },
};
