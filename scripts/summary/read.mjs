// The summary's input: the command line, the window it asks for, and the records of the event log's daily files.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { CouldNotEvaluate } from "./shared.mjs";

/** The options a command line and its environment give, unchecked. */
export function parseArgs(args, env) {
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
  };
  const options = {
    dir: opt("--dir", env.RUNNERS_IO_EVENT_LOG_DIR),
    sinceArg: opt("--since", "24h"),
    gapMinutes: Number(opt("--gap-minutes", "12")),
    asJson: args.includes("--json"),
    github: args.includes("--github"),
    githubApi: opt("--github-api", "https://api.github.com").replace(/\/+$/, ""),
    // The check shares its GitHub login with every session and tool on it: below this many requests left it stops, as
    // "could not evaluate", rather than spend the rest.
    githubFloor: Number(opt("--github-floor", "1500")),
  };
  return options;
}

/** Whether an address is this machine's, by its host name. */
function isLocal(address) {
  let host = "";
  try {
    const u = new URL(address);
    host = u.protocol === "http:" || u.protocol === "https:" ? u.hostname : "";
  } catch {
    // Not a URL: the host stays empty, which is not this machine.
  }
  return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(host);
}

/**
 * Refuses a GitHub address the login must not reach. The github.com login goes to api.github.com only. This machine
 * is accepted under RUNNERS_IO_TEST_FAKE_GITHUB=1, for the tests' fake GitHub; any other address, a local port
 * included, would be handed the user's token.
 */
function checkGitHubApi(githubApi, env) {
  if (githubApi === "https://api.github.com") return;
  if (isLocal(githubApi) && env.RUNNERS_IO_TEST_FAKE_GITHUB === "1") return;
  throw new CouldNotEvaluate(
    `--github-api accepts only https://api.github.com, so your github.com login goes nowhere else: ${githubApi}`,
  );
}

/** The window's start in milliseconds, after refusing options the check cannot run with. */
export function windowStart(options, env, now = Date.now()) {
  if (!options.dir) throw new CouldNotEvaluate("pass --dir, or set RUNNERS_IO_EVENT_LOG_DIR");
  checkGitHubApi(options.githubApi, env);
  const rel = /^(\d+)([hd])$/.exec(options.sinceArg);
  const since = rel ? now - Number(rel[1]) * (rel[2] === "h" ? 3_600_000 : 86_400_000) : Date.parse(options.sinceArg);
  if (!Number.isFinite(since)) throw new CouldNotEvaluate(`--since ${options.sinceArg} is neither like 24h nor a time`);
  return since;
}

/** The log's daily files, in the directory and in the channel's own subfolder of it. */
function logFiles(dir) {
  try {
    // Every day's file is read: a subscription made before the window still says which events its watch chose.
    // The channel writes into its own subfolder (channel/src/eventlog.ts EVENT_LOG_SUBDIR). Files directly in the
    // directory are read too.
    const days = (d) =>
      readdirSync(d)
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
        .map((f) => join(d, f));
    const own = join(dir, "runners-io-events");
    return [...days(dir), ...(existsSync(own) ? days(own) : [])];
  } catch (error) {
    throw new CouldNotEvaluate(`${dir} cannot be read: ${error.message}`);
  }
}

/** Sorts one daily file's lines into `log`: a record of the window, an older choice of watch, or an unreadable line. */
function readDay(log, file, since, firstDay) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (Date.parse(r.t) >= since) log.records.push(r);
      else if (r.type === "subscribe" || r.type === "unsubscribe") log.before.push(r);
    } catch {
      if (basename(file).slice(0, 10) >= firstDay) log.unreadable++;
    }
  }
}

/**
 * The window's records, oldest first, with the subscribe and unsubscribe records from before it (what each watch the
 * window inherits chose) and how many lines since its first day could not be parsed.
 */
export function readLog(dir, since) {
  const log = { records: [], before: [], unreadable: 0 };
  const firstDay = new Date(since).toISOString().slice(0, 10);
  for (const f of logFiles(dir).sort((a, b) => basename(a).localeCompare(basename(b))))
    readDay(log, f, since, firstDay);
  log.before.sort((a, b) => a.t.localeCompare(b.t));
  log.records.sort((a, b) => a.t.localeCompare(b.t));
  if (!log.records.length) throw new CouldNotEvaluate(`no records in ${dir} since ${new Date(since).toISOString()}`);
  return log;
}
