#!/usr/bin/env node
// Summarises the channel's event log (RUNNERS_IO_EVENT_LOG_DIR, channel/src/eventlog.ts).
//
//   node scripts/event-log-summary.mjs --dir <dir> [--since 24h|<ISO time>] [--github] [--json]
//
// For the window it prints the sessions that wrote, events per kind (sent, filtered or error), latency per kind from
// GitHub's time to the push, API errors, setup problems, requests per session per hour, and gaps: a live process
// silent for more than --gap-minutes (default 12, and a heartbeat is written every 5).
// With --github it asks GitHub what happened on every watched pull request, and lists as a miss each change inside a
// watched window that no session was sent. A change the channel could not have seen between two looks counts as
// overtaken, and a run that failed on a commit the PR had moved past as superseded. Times are compared as times,
// never as strings: "09:50:15Z" sorts after "09:50:15.145Z".
//
// Exit 0: nothing found. Exit 1: a miss, a gap, an event that could not be sent, or a setup problem.
// Exit 2: could not evaluate (no records in the window, or GitHub could not be read), never an all-clear.
//
// This file is the command line only: the work is in scripts/summary/ (read, analyse, github-audit, render).
import { analyse, findings, summarise } from "./summary/analyse.mjs";
import { auditGitHub } from "./summary/github-audit.mjs";
import { parseArgs, readLog, windowStart } from "./summary/read.mjs";
import { couldNotEvaluateLine, renderJson, renderText } from "./summary/render.mjs";
import { CouldNotEvaluate } from "./summary/shared.mjs";

/** Reads, analyses and, when asked, audits; returns the output and the exit status. */
async function main(args, env) {
  const options = parseArgs(args, env);
  const since = windowStart(options, env);
  const log = readLog(options.dir, since);
  const analysis = analyse(log.records, options.gapMinutes);
  const github = options.github ? await auditGitHub({ log, analysis, since, options, env }) : null;
  const summary = summarise({ since, log, analysis, github });
  return {
    output: options.asJson ? renderJson(summary) : renderText(summary, options.gapMinutes),
    status: findings(summary) ? 1 : 0,
  };
}

try {
  const { output, status } = await main(process.argv.slice(2), process.env);
  process.stdout.write(output);
  process.exit(status);
} catch (error) {
  if (!(error instanceof CouldNotEvaluate)) throw error;
  process.stderr.write(couldNotEvaluateLine(error.message));
  process.stdout.write(couldNotEvaluateLine(error.message));
  process.exit(2);
}
