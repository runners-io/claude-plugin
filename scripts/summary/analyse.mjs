// What the log alone says: the sessions that wrote, their gaps and API use, events per kind and their latency, API
// errors and setup problems, and the summary these make.

// A session silent for longer than a heartbeat interval (5 min, plus slack) with no stop record has ended: killed or
// crashed. It watched until its last record, not until now. It is listed but is not a finding on its own, because a
// session ended with a signal looks the same.
const ENDED_AFTER_MS = 6 * 60_000;

/** Each session's first and last record, whether it stopped, and its records, by session id. */
function sessionsOf(records) {
  const sessions = new Map();
  for (const r of records) {
    const s = sessions.get(r.session) ?? {
      session: r.session,
      project: r.project,
      first: r.t,
      last: r.t,
      stopped: false,
      records: [],
    };
    s.last = r.t;
    if (r.type === "stop") s.stopped = true;
    if (r.type === "start") s.stopped = false;
    s.records.push(r);
    sessions.set(r.session, s);
  }
  return sessions;
}

/**
 * What one session asked GitHub per hour, from the running totals its heartbeats carry. The totals are the
 * process's own, so a channel restarted inside the session starts again from zero: a total lower than the one
 * before it is counted from zero, not as a negative. Answers read from the shared store are not requests.
 */
export function requestsPerHour(beats) {
  if (beats.length < 2) return null;
  const total = (q) => (q.ok ?? 0) + (q.not_modified ?? 0) + (q.other ?? 0);
  let requests = 0;
  let counted = 0;
  for (let i = 1; i < beats.length; i++) {
    const a = beats[i - 1].requests;
    const b = beats[i].requests;
    const reset = total(b) < total(a) || (b.ok ?? 0) < (a.ok ?? 0);
    requests += reset ? total(b) : total(b) - total(a);
    counted += reset ? (b.ok ?? 0) : (b.ok ?? 0) - (a.ok ?? 0);
  }
  const hours = (Date.parse(beats.at(-1).t) - Date.parse(beats[0].t)) / 3_600_000;
  if (hours <= 0) return null;
  return {
    requests,
    counted,
    hours: Math.round(hours * 100) / 100,
    per_hour: Math.round((requests / hours) * 10) / 10,
  };
}

/** The silences longer than `gapMinutes` between two records of one session, unless the first was its stop. */
function gapsOf(s, gapMinutes) {
  const gaps = [];
  let prev = null;
  for (const r of s.records) {
    if (prev && prev.type !== "stop") {
      const minutes = (Date.parse(r.t) - Date.parse(prev.t)) / 60_000;
      if (minutes > gapMinutes)
        gaps.push({
          session: s.session,
          project: s.project,
          from: prev.t,
          to: r.t,
          minutes: Math.round(minutes * 10) / 10,
        });
    }
    prev = r;
  }
  return gaps;
}

/** The lowest rate limit any heartbeat reported, each session's last request totals, and its requests per hour. */
function apiUse(sessions) {
  let minRate = null;
  const requests = {};
  const perHour = {};
  for (const s of sessions.values()) {
    const beats = s.records.filter((r) => r.type === "heartbeat");
    for (const r of beats) {
      if (typeof r.rate_remaining === "number")
        minRate = minRate === null ? r.rate_remaining : Math.min(minRate, r.rate_remaining);
      if (r.requests) requests[s.session] = r.requests;
    }
    const rate = requestsPerHour(beats.filter((r) => r.requests));
    if (rate) perHour[s.session] = rate;
  }
  return { min_rate_remaining: minRate, requests_by_session: requests, requests_per_hour: perHour };
}

/** Counts one event record by kind and outcome, and keeps it for the send errors or the latency of its kind. */
function countEvent(counts, r) {
  counts.events[r.kind] ??= { sent: 0, filtered: 0, error: 0 };
  const e = counts.events[r.kind];
  e[r.outcome] = (e[r.outcome] ?? 0) + 1;
  if (r.outcome === "error") counts.sendErrors.push({ t: r.t, kind: r.kind, repo: r.repo, pr: r.pr, error: r.error });
  if (r.outcome === "sent" && typeof r.latency_ms === "number") {
    counts.latencies[r.kind] ??= [];
    counts.latencies[r.kind].push(r);
  }
}

/** Events per kind and outcome, the sent events that carry a latency, API errors and setup problems. */
function countRecords(records) {
  const counts = { events: {}, latencies: {}, errors: {}, problems: {}, sendErrors: [] };
  for (const r of records) {
    if (r.type === "event") {
      countEvent(counts, r);
    } else if (r.type === "api_error") {
      const key = r.result === "retry" ? `retry: ${r.reason}` : r.result;
      counts.errors[key] = (counts.errors[key] ?? 0) + 1;
    } else if (r.type === "problem") {
      counts.problems[r.kind] = (counts.problems[r.kind] ?? 0) + 1;
    }
  }
  return counts;
}

/** The count, median and worst latency of each kind, from GitHub's time to the push. */
function latencyByKind(latencies) {
  const latency = {};
  for (const [kind, list] of Object.entries(latencies)) {
    const sorted = [...list].sort((a, b) => a.latency_ms - b.latency_ms);
    const mid = Math.floor(sorted.length / 2);
    const median =
      sorted.length % 2
        ? sorted[mid].latency_ms
        : Math.round((sorted[mid - 1].latency_ms + sorted[mid].latency_ms) / 2);
    const w = sorted.at(-1);
    latency[kind] = {
      count: sorted.length,
      median_ms: median,
      worst_ms: w.latency_ms,
      worst: { t: w.t, repo: w.repo, pr: w.pr, run_id: w.run_id ?? null },
    };
  }
  return latency;
}

/** Sessions launched without the channel flag: the channel logs channel_inactive and does not poll. */
function channelInactive(records) {
  const inactive = records.filter((r) => r.type === "channel_inactive");
  return {
    sessions: new Set(inactive.map((r) => r.session)).size,
    projects: [...new Set(inactive.map((r) => r.project))].sort(),
  };
}

/** Everything the window's records say without asking GitHub. */
export function analyse(records, gapMinutes, now = Date.now()) {
  const sessions = sessionsOf(records);
  const endedWithoutStop = [...sessions.values()]
    .filter((s) => !s.stopped && now - Date.parse(s.last) > ENDED_AFTER_MS)
    .map((s) => ({ session: s.session, project: s.project, last: s.last }));
  const counts = countRecords(records);
  return {
    sessions,
    endedWithoutStop,
    ended: new Set(endedWithoutStop.map((e) => e.session)),
    gaps: [...sessions.values()].flatMap((s) => gapsOf(s, gapMinutes)),
    api: apiUse(sessions),
    events: counts.events,
    latency: latencyByKind(counts.latencies),
    errors: counts.errors,
    problems: counts.problems,
    sendErrors: counts.sendErrors,
    channelInactive: channelInactive(records),
  };
}

/** The summary that is printed: the window, the analysis and, when GitHub was asked, its audit. */
export function summarise({ since, log, analysis, github }) {
  return {
    window: {
      since: new Date(since).toISOString(),
      until: new Date().toISOString(),
      records: log.records.length,
      unreadable_lines: log.unreadable,
    },
    sessions: [...analysis.sessions.values()].map(({ records: _, ...s }) => s),
    events: analysis.events,
    latency: analysis.latency,
    channel_inactive: analysis.channelInactive,
    errors: analysis.errors,
    problems: analysis.problems,
    send_errors: analysis.sendErrors,
    gaps: analysis.gaps,
    ended_without_stop: analysis.endedWithoutStop,
    api: analysis.api,
    github,
  };
}

/** How many findings a summary holds: gaps, events that could not be sent, kinds of setup problem, and misses. */
export function findings(summary) {
  return (
    summary.gaps.length +
    summary.send_errors.length +
    Object.keys(summary.problems).length +
    (summary.github?.misses.length ?? 0)
  );
}
