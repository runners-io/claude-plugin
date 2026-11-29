#!/usr/bin/env node
// PostToolUse hook: hands the pull requests a tool call's output names to this session's runners-io channel, and
// tells Claude when Claude itself opened one.
//
// A prompt to subscribe can be ignored, and most PRs are opened by scripts whose command never says `gh pr create`.
// So the hook writes a file per PR under `<shared root>/requests/<claude pid>/`, which the channel reads
// (channel/src/hookrequests.ts). A PR URL in output is text anyone can write (a log, a README, a comment), so only a
// PR in the session folder's own repository is handed over, or in its `upstream` remote's when the clone is a fork.
// The channel keeps it only if GitHub says it is open, new and opened by the signed-in login.
//
// It never blocks: every path exits 0, and it prints nothing unless it found the PR it is talking about.
// Dependency-free plain JavaScript, Node 20. Input (stdin): Claude Code's PostToolUse JSON, for a Bash call or an
// MCP tool named like `create_pull_request`.
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PULL_URL, repoOfRemote } from "../lib/github-names.mjs";
import { findLaunch } from "../lib/launch.mjs";
import { cacheRoot } from "../lib/paths.mjs";
import { ensureOwnFolder, writeFileAtomic } from "../lib/private-fs.mjs";
import { findProgram } from "../lib/programs.mjs";
import { readsGitHubCom } from "../lib/proxy.mjs";
import { runSync } from "../lib/run.mjs";

const PR_URL_ALL = new RegExp(`${PULL_URL}(?![\\d])`, "g");
/** At most this many PRs are handed over from one tool call's output (a long log can name dozens). */
const MAX_REQUESTS = 5;
/** How long one git command may take: a hook must never hold up the tool call it follows. */
const GIT_TIMEOUT_MS = 3000;
const PR_URL = new RegExp(`${PULL_URL}(?![\\d])`);
/** A line that is a PR's address and nothing else, as `gh pr create` prints it. */
const PR_URL_LINE = new RegExp(`^${PULL_URL}/?$`);
const GH_PR_CREATE = /(?:^|[\s;&|(])gh\s+pr\s+create\b/;
const CREATE_TOOL = /^mcp__.+__create_pull_request$/;

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => {
      data += d;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(""));
  });
}

function text(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** The session's repositories as a lower-case list: `own` is one `owner/name` or several (a fork and its parent). */
function repos(own) {
  return (Array.isArray(own) ? own : [own]).filter((r) => typeof r === "string" && r).map((r) => r.toLowerCase());
}

/**
 * The PR this session just opened, as text asking Claude to subscribe, or null. Only the create's own result counts:
 * anything else in the output (a log, a README) is text a stranger can write, so a PR named there is never offered.
 */
export function contextFor(input, own) {
  const created = createdPr(input, own);
  if (!created) return null;
  const { repo, pr } = created;
  return (
    `You opened ${repo} PR #${pr}. Call the runners-io channel's subscribe tool now ` +
    `(mcp__plugin_runners-io_runners-io__subscribe) with repo="${repo}" pr=${pr}: without it this session is not told ` +
    "when that PR's CI fails, waits for approval or finishes, or when it gets a merge conflict " +
    `(unless a repository scope already covers ${repo}: list_subscriptions shows the scopes, and then no call is needed). ` +
    'Results arrive as <channel source="runners-io"> events if this session was started with the runners-io channel; ' +
    "if none arrive, call ci_status to check."
  );
}

/**
 * The PR a create in this tool call made, in one of the session's repositories `own`, or null. For Bash, only a last
 * output line that is nothing but the PR's address, as `gh pr create` prints it.
 */
export function createdPr(input, own) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const session = repos(own);
  if (!session.length) return null;
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  let m = null;
  if (tool === "Bash") {
    const command = typeof input.tool_input?.command === "string" ? input.tool_input.command : "";
    if (!GH_PR_CREATE.test(command)) return null;
    const res = input.tool_response;
    const stdout = typeof res?.stdout === "string" ? res.stdout : "";
    const last =
      stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .at(-1) ?? "";
    m = PR_URL_LINE.exec(last);
  } else if (CREATE_TOOL.test(tool)) {
    m = PR_URL.exec(text(input.tool_response));
  } else {
    return null;
  }
  if (!m) return null;
  const repo = `${m[1]}/${m[2].replace(/\.git$/, "")}`;
  const pr = Number(m[3]);
  if (!Number.isSafeInteger(pr) || pr < 1) return null;
  if (!session.includes(repo.toLowerCase())) return null;
  return { repo, pr };
}

/** The PRs named in a tool call's output: any Bash output (a script may have opened one), or a create tool's result. */
export function prsIn(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  let haystack = "";
  if (tool === "Bash") {
    const res = input.tool_response;
    haystack = typeof res?.stdout === "string" ? res.stdout : text(res);
  } else if (CREATE_TOOL.test(tool)) {
    haystack = text(input.tool_response);
  } else {
    return [];
  }
  const seen = new Map();
  for (const m of haystack.matchAll(PR_URL_ALL)) {
    const repo = `${m[1]}/${m[2].replace(/\.git$/, "")}`;
    const pr = Number(m[3]);
    if (!Number.isSafeInteger(pr) || pr < 1) continue;
    seen.set(`${repo.toLowerCase()}#${pr}`, { repo, pr });
    if (seen.size >= MAX_REQUESTS) break;
  }
  return [...seen.values()];
}

/**
 * Writes one file per PR under `<root>/requests/<claudePid>/` for that Claude process's channel, and answers how
 * many. The channel, not the hook, decides whether a PR is new enough to watch.
 */
export function handOver(prs, { claudePid, root, now }) {
  if (!Number.isSafeInteger(claudePid) || claudePid < 2 || prs.length === 0) return 0;
  let written = 0;
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    ensureOwnFolder(root);
    ensureOwnFolder(join(root, "requests"));
    const dir = join(root, "requests", String(claudePid));
    ensureOwnFolder(dir);
    for (const { repo, pr } of prs) {
      const name = createHash("sha256").update(`${repo.toLowerCase()}#${pr}`).digest("hex").slice(0, 24);
      writeFileAtomic(join(dir, `${name}.json`), JSON.stringify({ repo, pr, at: now }));
      written++;
    }
  } catch {
    // Not our folder, or no disk: the prompt below still asks Claude to subscribe.
  }
  return written;
}

/**
 * The GitHub repository a remote of the session's folder names, or null. git is started by its absolute path from
 * PATH (programs.mjs): the folder is a repository, and a file named git in it must never be the one that runs.
 */
export function repoOfFolder(cwd, remote = "origin", env = process.env) {
  if (typeof cwd !== "string" || !cwd) return null;
  const git = findProgram("git", env);
  if (!git) return null;
  try {
    return repoOfRemote(runSync(git, ["-C", cwd, "remote", "get-url", remote], { timeoutMs: GIT_TIMEOUT_MS }));
  } catch {
    return null;
  }
}

/** The repository the clone was forked from, read from its `upstream` remote, or null. The hook makes no request. */
function parentOfFolder(cwd) {
  return repoOfFolder(cwd, "upstream");
}

/**
 * The hook's work: hands every PR the output names to this session's channel, and returns the text for Claude, or
 * null. `launch` is called only when the output names a PR, because it walks the process table.
 */
export function handle(
  input,
  { launch, root, now, env = process.env, repoOf = repoOfFolder, parentOf = parentOfFolder },
) {
  const prs = prsIn(input);
  if (!prs.length) return null;
  // The addresses read here are github.com's. With another GitHub host set (RUNNERS_IO_GITHUB_API), the same name is
  // another repository there, so nothing is handed over or said.
  if (!readsGitHubCom(env)) return null;
  const origin = repoOf(input?.cwd);
  // The session's own repositories: the folder's, and for a fork the one its pull requests are opened on.
  const own = origin ? [origin, parentOf(input?.cwd)].filter(Boolean) : [];
  const prompt = contextFor(input, own);
  if (
    String(env.RUNNERS_IO_AUTO_SUBSCRIBE ?? "")
      .trim()
      .toLowerCase() === "off"
  )
    return prompt;
  const session = repos(own);
  const mine = prs.filter((p) => session.includes(p.repo.toLowerCase()));
  if (!mine.length) return prompt;
  const l = launch();
  if (l?.state !== "on" || !l.claudePid) return prompt;
  const handed = handOver(mine, { claudePid: l.claudePid, root, now }) > 0;
  if (!prompt) return null;
  if (!handed) return prompt;
  // The PR this session's create made (contextFor's); the "now watching" text is given only if it was handed over.
  const { repo, pr } = createdPr(input, own);
  if (!mine.some((p) => p.repo.toLowerCase() === repo.toLowerCase() && p.pr === pr)) return prompt;
  return (
    `runners-io is now watching ${repo} PR #${pr} for this session: no subscribe call is needed. ` +
    "Its CI results (workflows failing or waiting for approval, all checks finished) and merge conflicts arrive here as " +
    '<channel source="runners-io"> events. ' +
    "Do not poll CI yourself; call ci_status only to see the current state on demand."
  );
}

async function main() {
  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    return;
  }
  const context = handle(input, { launch: () => findLaunch(process.ppid), root: cacheRoot(), now: Date.now() });
  if (!context) return;
  process.stdout.write(
    `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } })}\n`,
  );
}

const invoked = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  main().then(
    () => process.exit(0),
    // A failure nothing caught is reported as the plugin's own fault, then status 0 as always. The telemetry module is
    // loaded only here, so a hook that works never pays for it.
    (error) =>
      import("../lib/telemetry/sender.mjs")
        .then(({ createTelemetry, manifestVersion }) =>
          createTelemetry({ component: "hook:pr-created", version: manifestVersion() }).report(error),
        )
        .catch(() => {
          // A fault report that cannot be sent is dropped: the hook still exits 0.
        })
        .finally(() => process.exit(0)),
  );
}
