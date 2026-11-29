// The check against GitHub: for each watched pull request, what GitHub says happened against what the log says was
// sent. A change inside a watched window that no session was sent is a miss. One the channel could not have seen
// between two looks is overtaken, and a run that failed on a commit the pull request had moved past is superseded.
// The requests are made one at a time, in a fixed order, because the login's hourly limit is shared.
import { execFileSync } from "node:child_process";

import { BASE_EVERY_MS, BASE_IDLE_MS, baseVerdict, FINISHED_MAX_MS } from "../../channel/src/rules.mjs";
import { afterStart, CouldNotEvaluate, ms, within } from "./shared.mjs";

const GITHUB = "https://api.github.com";
// How often a watched pull request is looked at while its CI runs.
const POLL_MS = 60_000;
const FAILED = ["failure", "timed_out", "startup_failure"];
const NOT_CHECKED =
  "merge conflicts (GitHub keeps no history of them), pr.head_moved (whether this machine had the commit), pr.body_edited (REST keeps no edit history), pr.review_thread_resolved and pr.ready_to_merge (no history of either), ci.job_failed and ci.job_stuck_queued (a job's history does not say what the run was doing at the time) and review.requested (not tied to a watched pull request)";

// ---- the login and the requests

/** The GitHub token the check may use at `api`, or "" when there is none. */
export function githubToken(api, env) {
  // This machine is a GitHub only for the tests (the command line refuses any other address), and gets only the
  // tests' own token: the switch is an environment variable, so the user's real login must never follow it to a
  // local port.
  if (api !== GITHUB) return env.RUNNERS_IO_TEST_GITHUB_TOKEN?.trim() ?? "";
  if (env.GH_TOKEN?.trim()) return env.GH_TOKEN.trim();
  if (env.GITHUB_TOKEN?.trim()) return env.GITHUB_TOKEN.trim();
  try {
    return execFileSync("gh", ["auth", "token", "--hostname", "github.com"], {
      encoding: "utf8",
      timeout: 10_000,
    }).trim();
  } catch {
    return "";
  }
}

/** A reader of GitHub's REST API that counts its requests and stops below `floor` requests left for the login. */
export function githubClient({ api, floor, auth }) {
  let requests = 0;
  return {
    count: () => requests,
    async get(path) {
      const res = await fetch(`${api}${path}`, {
        headers: {
          authorization: `Bearer ${auth}`,
          accept: "application/vnd.github+json",
          "user-agent": "runners-io-event-log-summary",
        },
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      requests++;
      const left = Number(res.headers.get("x-ratelimit-remaining"));
      if (res.headers.has("x-ratelimit-remaining") && Number.isFinite(left) && left < floor) {
        throw new CouldNotEvaluate(
          `GitHub has ${left} requests left for this login, below the floor of ${floor} (--github-floor): stopped after ${requests} request(s), so the rest is left for everything else that shares it`,
        );
      }
      if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} for ${path.split("?")[0]}`);
      return res.json();
    },
  };
}

// ---- when each pull request was watched

/** What a subscribe record asked for: "all", or a list of kinds. */
const choiceOf = (r) => (Array.isArray(r.events) ? r.events : "all");
const sameChoice = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What each session's subscriptions chose, as of the window's start: a watch the window inherits (opened by a
 * heartbeat's watching list, which names the PR but not the choice) keeps it.
 */
function inheritedChoices(before) {
  const chosen = new Map();
  const forget = (session) => {
    for (const sk of [...chosen.keys()]) if (sk.startsWith(`${session}|`)) chosen.delete(sk);
  };
  for (const r of before) {
    if (r.type === "unsubscribe" && !r.repo) forget(r.session);
    else if (r.repo && r.pr) {
      const sk = `${r.session}|${r.repo}#${r.pr}`;
      if (r.type === "subscribe") chosen.set(sk, choiceOf(r));
      else chosen.delete(sk);
    }
  }
  return chosen;
}

// A window is [from, to, events, session]. `events` is what the subscription asked for ("all", or a list of
// kinds), and a kind it excluded is not expected.
function close(w, key, from, to, events = "all", session = null) {
  (w.windows.get(key) ?? w.windows.set(key, []).get(key)).push([from, to, events, session]);
}

// A subscription older than the window has no subscribe record in it. A heartbeat's `watching` list names what its
// session watched, so a PR it names with no window open counts from the window's start.
function noteHeartbeat(w, r) {
  if (Number(r.subscriptions) > 0) w.saidWatching = true;
  for (const key of Array.isArray(r.watching) ? r.watching : []) {
    const sk = `${r.session}|${key}`;
    if (!w.open.has(sk) && !w.closed.has(sk))
      w.open.set(sk, { from: w.windowStart, events: w.chosen.get(sk) ?? "all" });
  }
}

// Unsubscribe-all names no PR: it closes every window its session has open.
function noteUnsubscribeAll(w, r) {
  for (const [sk, o] of [...w.open]) {
    if (!sk.startsWith(`${r.session}|`)) continue;
    close(w, sk.slice(sk.indexOf("|") + 1), o.from, r.t, o.events, r.session);
    w.open.delete(sk);
    w.closed.add(sk);
  }
}

function noteSubscribe(w, r, key, sk) {
  const events = choiceOf(r);
  const o = w.open.get(sk);
  if (o && !sameChoice(o.events, events)) close(w, key, o.from, r.t, o.events, r.session); // a new choice from now on
  if (!o || !sameChoice(o.events, events)) w.open.set(sk, { from: r.t, events });
}

// An unsubscribe with nothing open closes a window the session held from before the window's start.
function noteUnsubscribe(w, r, key, sk) {
  const o = w.open.get(sk);
  close(w, key, o?.from ?? (w.closed.has(sk) ? r.t : w.windowStart), r.t, o?.events ?? "all", r.session);
  w.open.delete(sk);
  w.closed.add(sk);
}

function noteRecord(w, r) {
  if (r.type === "heartbeat") return noteHeartbeat(w, r);
  if (r.type === "unsubscribe" && !r.repo) return noteUnsubscribeAll(w, r);
  if (!r.repo || !r.pr) return;
  const key = `${r.repo}#${r.pr}`;
  const sk = `${r.session}|${key}`;
  if (r.type === "subscribe") noteSubscribe(w, r, key, sk);
  if (r.type === "unsubscribe") noteUnsubscribe(w, r, key, sk);
}

/**
 * When each PR was watched: from each subscribe to its unsubscribe (or its session's last moment), across all
 * sessions, by "repo#pr". `saidWatching` is whether any heartbeat counted a watched PR.
 */
export function watchWindows(log, since, analysis) {
  const w = {
    windows: new Map(),
    open: new Map(),
    closed: new Set(),
    chosen: inheritedChoices(log.before),
    windowStart: new Date(since).toISOString(),
    saidWatching: false,
  };
  for (const r of log.records) noteRecord(w, r);
  const lastBySession = new Map(
    [...analysis.sessions.values()].map((s) => [
      s.session,
      s.stopped || analysis.ended.has(s.session) ? s.last : new Date().toISOString(),
    ]),
  );
  for (const [sk, o] of w.open) {
    const [session, key] = sk.split("|");
    close(w, key, o.from, lastBySession.get(session), o.events, session);
  }
  return { windows: w.windows, saidWatching: w.saidWatching };
}

const sortedKinds = (kinds) => JSON.stringify(Array.isArray(kinds) ? [...kinds].sort() : null);
const muteKey = (r) => (r.repo && r.pr ? `${r.repo}#${r.pr}` : null);

// An unmute ends the mute it repeats, or every mute (all: true).
function endMutes(mutes, r) {
  for (const m of mutes) {
    if (m.session !== r.session || m.to) continue;
    if (r.all || (m.key === muteKey(r) && sortedKinds(m.kinds) === sortedKinds(r.kinds))) m.to = r.t;
  }
}

/**
 * What each session muted, and when. A mute names a PR or (key null) every PR, and kinds or (null) every kind. One
 * that names a workflow is left out, because a kind-level check cannot tell it apart, so the change stays expected.
 */
export function mutesOf(log) {
  const mutes = [];
  for (const r of [...log.before, ...log.records]) {
    if (r.type === "unmute") endMutes(mutes, r);
    if (r.type !== "mute" || r.workflow) continue;
    mutes.push({
      session: r.session,
      key: muteKey(r),
      kinds: Array.isArray(r.kinds) ? r.kinds : null,
      from: r.t,
      to: null,
    });
  }
  return mutes;
}

// ---- what the channel owed, and what it sent

// Sent or filtered: either way the channel saw the change. Filtered means the subscription did not want it told.
const seen = (r) => r.type === "event" && (r.outcome === "sent" || r.outcome === "filtered");

function muted(audit, session, key, kind, t) {
  return audit.mutes.some(
    (m) =>
      m.session === session &&
      (m.key === null || m.key === key) &&
      (m.kinds === null || m.kinds.includes(kind)) &&
      ms(t) >= ms(m.from) &&
      (!m.to || ms(t) < ms(m.to)),
  );
}

/**
 * Whether a change at time t was the channel's to report. "in": a window that wanted it stayed open one poll after
 * t. "overtaken": it closed within one poll, before the next look. Otherwise "out". A merge or close needs
 * FINISHED_MAX_MS, because a PR whose CI has finished is not looked at every poll (cadence.ts).
 */
function where(audit, key, t, kind) {
  const closing = kind === "pr.merged" || kind === "pr.closed";
  // After GitHub merged or closed the PR the channel reports only that, so for every other kind the window ends at
  // GitHub's time, not at the unsubscribe the session logged when it noticed.
  const end = closing ? null : audit.prEnds.get(key);
  const reach = closing ? FINISHED_MAX_MS : POLL_MS;
  const wanting = (audit.windows.get(key) ?? [])
    .filter(
      ([a, b, ev, session]) =>
        within(t, a, b) && (ev === "all" || ev.includes(kind)) && !muted(audit, session, key, kind, t),
    )
    .map(([a, b, ev, session]) => [a, end && ms(end) < ms(b) ? end : b, ev, session]);
  if (wanting.some(([, b]) => ms(b) - ms(t) >= reach)) return "in";
  return wanting.length ? "overtaken" : "out";
}

const inside = (audit, key, t, kind) => where(audit, key, t, kind) !== "out";

/** When each of the PR's watches began, oldest first. */
const watchStarts = (audit, key) => (audit.windows.get(key) ?? []).map(([a]) => a).sort((x, y) => ms(x) - ms(y));

/** The oldest creation time among a page of runs. */
const oldestCreated = (runs) =>
  runs
    .map((r) => r.created_at)
    .filter(Boolean)
    .sort()[0];

// Whether the log accounts for a change of `kind` at `at`. `early` is how long before that time a record may be, in
// ms: a local log line can be stamped seconds after the state the channel read.
function accounted(audit, pr, kind, at, also = () => true, early = 5_000) {
  return audit.records.some(
    (r) =>
      seen(r) &&
      `${r.repo}#${r.pr}` === pr.key &&
      r.kind === kind &&
      Date.parse(r.t) >= Date.parse(at) - early &&
      also(r),
  );
}

/** Counts a change the channel owed and the log does not account for: overtaken, or a miss. */
function expect(audit, pr, kind, at, extra = {}, also, early) {
  const w = where(audit, pr.key, at, kind);
  if (w === "out" || accounted(audit, pr, kind, at, also, early)) return;
  if (w === "overtaken") audit.overtaken++;
  else audit.misses.push({ kind, repo: pr.repo, pr: Number(pr.number), github_at: at, ...extra });
}

// A look at the PR between two times: an event a session watching it logged for it, sent or filtered.
function lookedBetween(audit, pr, a, b) {
  const [from, to] = [Date.parse(a), Date.parse(b)];
  const watchers = new Set(
    (audit.windows.get(pr.key) ?? [])
      .filter(([wa, wb]) => Date.parse(wa) <= to && Date.parse(wb) >= from)
      .map(([, , , who]) => who),
  );
  return audit.records.some(
    (r) =>
      seen(r) &&
      `${r.repo}#${r.pr}` === pr.key &&
      watchers.has(r.session) &&
      Date.parse(r.t) > from &&
      Date.parse(r.t) < to,
  );
}

// ---- one pull request, one kind of thing at a time

/** Reads the pull request and notes when GitHub merged or closed it. */
async function readPull(audit, pr) {
  pr.pull = await audit.github.get(`/repos/${pr.repo}/pulls/${pr.number}`);
  pr.closedAt = pr.pull.merged_at ?? pr.pull.closed_at;
  if (pr.closedAt) audit.prEnds.set(pr.key, pr.closedAt);
}

/** The merge or close. */
function auditClose(audit, pr) {
  const closeKind = pr.pull.merged_at ? "pr.merged" : "pr.closed";
  if (!pr.closedAt || !inside(audit, pr.key, pr.closedAt, closeKind)) return;
  if (audit.sentKinds.has(`${pr.key}|${closeKind}`)) return;
  if (where(audit, pr.key, pr.closedAt, closeKind) === "overtaken") audit.overtaken++;
  else audit.misses.push({ kind: closeKind, repo: pr.repo, pr: Number(pr.number), github_at: pr.closedAt });
}

/**
 * Reads the PR's commits and the runs of its head branch in its head repository, 100 a page back to before its first
 * window (at most 5 pages), kept by commit. One read per commit would cost a request for every update a merge queue
 * makes.
 */
async function readHeadRuns(audit, pr) {
  const { repo, pull } = pr;
  const commits = await audit.github.get(`/repos/${repo}/pulls/${pr.number}/commits?per_page=100`);
  const shas = [...new Set([...commits.map((c) => c.sha), pull.head?.sha].filter(Boolean))];
  pr.runsBySha = new Map(shas.map((sha) => [sha, []]));
  const headRef = pull.head?.ref;
  const headRepo = (pull.head?.repo?.full_name ?? repo).toLowerCase();
  const firstWatch = watchStarts(audit, pr.key)[0];
  for (let page = 1; headRef && page <= 5; page++) {
    const q = new URLSearchParams({ branch: headRef, per_page: "100", page: String(page) });
    const got = (await audit.github.get(`/repos/${repo}/actions/runs?${q}`)).workflow_runs ?? [];
    for (const run of got) {
      if (pr.runsBySha.has(run.head_sha) && (run.head_repository?.full_name ?? repo).toLowerCase() === headRepo)
        pr.runsBySha.get(run.head_sha).push(run);
    }
    const oldest = oldestCreated(got);
    if (got.length < 100 || (oldest && ms(oldest) < ms(firstWatch))) break;
  }
  // A commit's push time is its first run's creation; the head at time T is the latest commit pushed by T.
  pr.pushed = shas
    .map((sha) => ({ sha, at: oldestCreated(pr.runsBySha.get(sha) ?? []) }))
    .filter((p) => p.at)
    .sort((a, b) => ms(a.at) - ms(b.at));
  pr.headAt = (t) => pr.pushed.filter((p) => ms(p.at) <= ms(t)).at(-1)?.sha;
}

/** One failed run on the commit that was the head when it failed. */
function auditFailedRun(audit, pr, run) {
  if (audit.sent.has(`${pr.key}|ci.workflow_failed|${run.id}`)) return;
  // A newer commit pushed within one poll of the failure: the channel's next look found the head moved.
  const replaced = pr.pushed.some((p) => ms(p.at) > ms(run.updated_at) && ms(p.at) - ms(run.updated_at) < POLL_MS);
  if (replaced || where(audit, pr.key, run.updated_at, "ci.workflow_failed") === "overtaken") {
    audit.overtaken++;
    return;
  }
  audit.misses.push({
    kind: "ci.workflow_failed",
    repo: pr.repo,
    pr: Number(pr.number),
    run_id: run.id,
    workflow: run.name,
    github_at: run.updated_at,
  });
}

/** Failed runs: one on a commit the PR had moved past is superseded, and rightly not sent. */
function auditFailedRuns(audit, pr) {
  for (const [sha, runs] of pr.runsBySha) {
    for (const run of runs) {
      if (run.status !== "completed" || !FAILED.includes(run.conclusion)) continue;
      if (!run.updated_at || !inside(audit, pr.key, run.updated_at, "ci.workflow_failed")) continue;
      if (pr.headAt(run.updated_at) !== sha) audit.superseded++;
      else auditFailedRun(audit, pr, run);
    }
  }
}

const ISSUE_KINDS = {
  labeled: "pr.labels_changed",
  unlabeled: "pr.labels_changed",
  ready_for_review: "pr.ready_for_review",
  convert_to_draft: "pr.converted_to_draft",
};

/**
 * The label changes that changed nothing the channel could see. A run of one label's changes, each the opposite of
 * the one before, within FINISHED_MAX_MS of it, with no look between: an even run leaves the label as it was, so none
 * of it was visible; an odd run leaves it changed, so the channel still owes the last change (add, take off, add
 * again went from without the label to with it).
 */
function cancelledLabelChanges(audit, pr, issueEvents) {
  // One label's changes, oldest first: a change undone before the next look changed nothing the channel could see.
  const labelChanges = issueEvents
    .filter((ev) => (ev.event === "labeled" || ev.event === "unlabeled") && ev.created_at && ev.label?.name)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const cancelled = new Set();
  const byLabel = new Map();
  for (const ev of labelChanges) byLabel.set(ev.label.name, [...(byLabel.get(ev.label.name) ?? []), ev]);
  for (const same of byLabel.values()) {
    let run = [];
    const end = () => {
      for (const ev of run.slice(0, run.length - (run.length % 2))) cancelled.add(ev);
      run = [];
    };
    for (const ev of same) {
      const prev = run.at(-1);
      const continues =
        prev &&
        prev.event !== ev.event &&
        Date.parse(ev.created_at) - Date.parse(prev.created_at) <= FINISHED_MAX_MS &&
        !lookedBetween(audit, pr, prev.created_at, ev.created_at);
      if (!continues) end();
      run.push(ev);
    }
    end();
  }
  return cancelled;
}

// The merge (or close) came before the next look after a label change: the channel reports only that.
function closedBeforeNextLook(audit, pr, ev) {
  const t = Date.parse(ev.created_at);
  return (
    Boolean(pr.closedAt) &&
    Date.parse(pr.closedAt) >= t &&
    Date.parse(pr.closedAt) - t <= FINISHED_MAX_MS &&
    !lookedBetween(audit, pr, ev.created_at, pr.closedAt)
  );
}

/** Labels and draft: GitHub's issue events (the first 100). */
async function auditIssueEvents(audit, pr) {
  const issueEvents = await audit.github.get(`/repos/${pr.repo}/issues/${pr.number}/events?per_page=100`);
  const cancelled = cancelledLabelChanges(audit, pr, issueEvents);
  for (const ev of issueEvents) {
    const kind = ISSUE_KINDS[ev.event];
    if (!kind || !ev.created_at) continue;
    if (kind === "pr.labels_changed" && (cancelled.has(ev) || closedBeforeNextLook(audit, pr, ev))) {
      if (where(audit, pr.key, ev.created_at, kind) !== "out" && !accounted(audit, pr, kind, ev.created_at))
        audit.overtaken++;
      continue;
    }
    expect(audit, pr, kind, ev.created_at);
  }
}

const REVIEW_KINDS = { APPROVED: "pr.approved", CHANGES_REQUESTED: "pr.changes_requested" };

/** Reviews: every review that approved or requested changes (REST keeps them all, the first 100). */
async function auditReviews(audit, pr) {
  for (const rv of await audit.github.get(`/repos/${pr.repo}/pulls/${pr.number}/reviews?per_page=100`)) {
    const kind = REVIEW_KINDS[rv.state];
    if (kind && rv.submitted_at)
      expect(audit, pr, kind, rv.submitted_at, { review_id: rv.id }, (r) =>
        String(r.review_url ?? "").endsWith(`#pullrequestreview-${rv.id}`),
      );
  }
}

/** Review threads: a new one is a review comment that replies to none (the first 100). */
async function auditReviewThreads(audit, pr) {
  for (const cm of await audit.github.get(`/repos/${pr.repo}/pulls/${pr.number}/comments?per_page=100`)) {
    if (!cm.in_reply_to_id && cm.created_at) {
      expect(audit, pr, "pr.review_thread_added", cm.created_at, { comment_id: cm.id }, (r) =>
        String(r.review_url ?? "").endsWith(`#discussion_r${cm.id}`),
      );
    }
  }
}

/** Flaky: a re-run on the head commit that passed after its previous attempt failed. */
async function auditFlaky(audit, pr) {
  for (const [sha, runs] of pr.runsBySha) {
    for (const run of runs) {
      if (run.status !== "completed" || !["success", "neutral"].includes(run.conclusion) || !(run.run_attempt > 1))
        continue;
      if (!run.updated_at || !inside(audit, pr.key, run.updated_at) || pr.headAt(run.updated_at) !== sha) continue;
      const before = await audit.github.get(`/repos/${pr.repo}/actions/runs/${run.id}/attempts/${run.run_attempt - 1}`);
      if (!FAILED.includes(before.conclusion)) continue;
      expect(audit, pr, "ci.flaky", run.updated_at, { run_id: run.id, workflow: run.name }, (r) => r.run_id === run.id);
    }
  }
}

// A base branch's push runs, back to before the earliest window, 100 a page and at most 10 pages: a workflow's last
// verdict can be older than the newest 100 runs.
async function readBaseHistory(audit, repo, ref) {
  const byId = new Map();
  for (let page = 1; page <= 10; page++) {
    const q = new URLSearchParams({ branch: ref, event: "push", per_page: "100", page: String(page) });
    const got = (await audit.github.get(`/repos/${repo}/actions/runs?${q}`)).workflow_runs ?? [];
    for (const r of got) byId.set(r.id, r);
    const oldest = oldestCreated(got);
    if (got.length < 100 || (oldest && ms(oldest) < ms(audit.earliest))) break;
  }
  return [...byId.values()];
}

// Read once per repository and branch and shared by every PR on it, because the login's hourly limit is shared with
// every other tool and session.
function baseHistory(audit, repo, ref) {
  const k = `${repo}@${ref}`;
  if (!audit.baseHistories.has(k)) audit.baseHistories.set(k, readBaseHistory(audit, repo, ref));
  return audit.baseHistories.get(k);
}

/** Each turn of the base between red and green after the watch began, replaying its runs as they finished. */
function baseTurns(done, start) {
  // A run GitHub dates at or before the watch's first second was in the first read, the baseline.
  let red = baseVerdict(done.filter((r) => !afterStart(r.updated_at, start))).red;
  const turns = [];
  for (const r of done) {
    if (!afterStart(r.updated_at, start)) continue;
    const v = baseVerdict(done.filter((x) => ms(x.updated_at) <= ms(r.updated_at)));
    if (v.red === red) continue;
    red = v.red;
    turns.push({ kind: red ? "base.red" : "base.green", at: r.updated_at });
  }
  return turns;
}

// A session reads a base branch once for all its PRs on it, and tells each turn once, on any one of them.
function watchersAt(audit, key, t, kind) {
  return new Set(
    (audit.windows.get(key) ?? [])
      .filter(([a, b, ev]) => within(t, a, b) && (ev === "all" || ev.includes(kind)))
      .map(([, , , who]) => who),
  );
}

function told(audit, pr, kind, at, watchers) {
  return audit.records.some(
    (x) =>
      seen(x) &&
      x.kind === kind &&
      x.repo === pr.repo &&
      watchers.has(x.session) &&
      (x.base ?? pr.baseRef) === pr.baseRef &&
      ms(x.t) >= ms(at) - 5_000,
  );
}

// The session's next read of the base after a turn: BASE_EVERY_MS while one of its PRs is busy, else BASE_IDLE_MS
// (poller.ts checkBases). Busy is judged from the log: a CI record dated inside the turn.
function nextRead(audit, from, to, watchers) {
  const busy = audit.records.some(
    (x) =>
      x.type === "event" &&
      String(x.kind ?? "").startsWith("ci.") &&
      watchers.has(x.session) &&
      x.github_at &&
      ms(x.github_at) >= ms(from) &&
      ms(x.github_at) <= ms(to),
  );
  return busy ? BASE_EVERY_MS : BASE_IDLE_MS;
}

/**
 * Whether a turn was undone before the next read: it changed nothing a read could see, so both halves are overtaken,
 * and the flip is listed once per repository, base and time.
 */
function undoneBeforeRead(audit, pr, turn, undo, watchers) {
  if (where(audit, pr.key, turn.at, turn.kind) === "out" || told(audit, pr, turn.kind, turn.at, watchers)) return false;
  const read = nextRead(audit, turn.at, undo.at, watchers);
  const lasted = ms(undo.at) - ms(turn.at);
  if (lasted > read) return false;
  for (const half of [turn, undo]) {
    const owed = where(audit, pr.key, half.at, half.kind) !== "out";
    if (owed && !told(audit, pr, half.kind, half.at, watchersAt(audit, pr.key, half.at, half.kind))) audit.overtaken++;
  }
  audit.overtakenBaseFlips.set(`${pr.repo}@${pr.baseRef}|${turn.at}`, {
    repo: pr.repo,
    base: pr.baseRef,
    kind: turn.kind,
    at: turn.at,
    undone_at: undo.at,
    seconds: Math.round(lasted / 1000),
    next_read_s: read / 1000,
  });
  return true;
}

/** The base branch: replay its push runs in the order they finished; each red <-> green is an event. */
async function auditBase(audit, pr) {
  pr.baseRef = pr.pull.base?.ref;
  if (!pr.baseRef || pr.closedAt) return;
  const baseRuns = await baseHistory(audit, pr.repo, pr.baseRef);
  const done = baseRuns
    .filter((r) => r.status === "completed" && r.updated_at)
    .sort((a, b) => ms(a.updated_at) - ms(b.updated_at));
  const turns = baseTurns(done, watchStarts(audit, pr.key)[0]);
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    const undo = turns[i + 1];
    const watchers = watchersAt(audit, pr.key, turn.at, turn.kind);
    if (undo && undoneBeforeRead(audit, pr, turn, undo, watchers)) {
      i++;
      continue;
    }
    if (!told(audit, pr, turn.kind, turn.at, watchers)) expect(audit, pr, turn.kind, turn.at);
  }
}

// What is read and audited for each pull request, in the order the requests are made.
const STEPS = [
  readPull,
  auditClose,
  readHeadRuns,
  auditFailedRuns,
  auditIssueEvents,
  auditReviews,
  auditReviewThreads,
  auditFlaky,
  auditBase,
];

/** Everything the audit reads from the log before it asks GitHub anything, and its running counts. */
function newAudit({ log, analysis, since, options, github }) {
  const { windows, saidWatching } = watchWindows(log, since, analysis);
  if (saidWatching && windows.size === 0) {
    // A heartbeat may carry how many PRs it watched but not which: "0 misses" here would be a check of nothing, so
    // it is not an all-clear.
    throw new CouldNotEvaluate(
      "heartbeats say a PR was watched, but no subscribe record or watching list in the window names it",
    );
  }
  const seenRecords = log.records.filter(seen);
  return {
    options,
    github,
    records: log.records,
    windows,
    mutes: mutesOf(log),
    // When GitHub merged or closed each PR, as its pull request is read.
    prEnds: new Map(),
    sent: new Set(seenRecords.map((r) => `${r.repo}#${r.pr}|${r.kind}|${r.run_id ?? ""}`)),
    sentKinds: new Set(seenRecords.map((r) => `${r.repo}#${r.pr}|${r.kind}`)),
    earliest: [...windows.values()]
      .flat()
      .map(([a]) => a)
      .sort((x, y) => ms(x) - ms(y))[0],
    baseHistories: new Map(),
    misses: [],
    superseded: 0,
    overtaken: 0,
    // Base turns undone before the next read could see them, once each per repository, base and time.
    overtakenBaseFlips: new Map(),
  };
}

/**
 * Asks GitHub what happened on every watched pull request and returns the misses, the superseded and overtaken
 * counts, and what was not checked. Throws CouldNotEvaluate when there is no login or GitHub cannot be read.
 */
export async function auditGitHub({ log, analysis, since, options, env }) {
  const auth = githubToken(options.githubApi, env);
  if (!auth) throw new CouldNotEvaluate("--github needs a GitHub login (gh auth login, or GH_TOKEN)");
  const github = githubClient({ api: options.githubApi, floor: options.githubFloor, auth });
  const audit = newAudit({ log, analysis, since, options, github });
  try {
    for (const key of audit.windows.keys()) {
      const [repo, number] = key.split("#");
      const pr = { key, repo, number };
      for (const step of STEPS) await step(audit, pr);
    }
  } catch (error) {
    if (error instanceof CouldNotEvaluate) throw error;
    throw new CouldNotEvaluate(`GitHub could not be read: ${error.message}`);
  }
  return {
    checked_prs: audit.windows.size,
    requests: github.count(),
    misses: audit.misses,
    superseded: audit.superseded,
    overtaken: audit.overtaken,
    overtaken_base_flips: [...audit.overtakenBaseFlips.values()].sort((a, b) => ms(a.at) - ms(b.at)),
    not_checked: NOT_CHECKED,
  };
}
