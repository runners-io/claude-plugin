// The summary as text or JSON, safe to print to a terminal.

// A record's text is printed to a terminal, and whoever names a workflow or a branch chooses its characters. A raw
// ESC or C1 sequence can clear the screen or rewrite earlier lines, so every printed line goes through printable(),
// and the JSON form escapes what JSON.stringify leaves raw.
const ESCAPE_SEQUENCE =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-_]|\u009b[0-?]*[ -/]*[@-~]|\u009d[^\u0007\u009c]*[\u0007\u009c]?/g;
// C0 (but the newline), DEL, C1, the line and paragraph separators, and the bidirectional overrides that reorder
// what a terminal shows.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g;

/** A text without the escape sequences and control characters that could drive a terminal. */
export function printable(text) {
  return String(text).replace(ESCAPE_SEQUENCE, "").replace(CONTROL, "");
}

/** JSON.stringify escapes C0 but not DEL, C1, the separators or the bidirectional overrides, so this does. */
export function printableJson(value) {
  return JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** The line that says the check could not be made, as written to both streams. */
export function couldNotEvaluateLine(why) {
  return `could not evaluate: ${printable(why)}\n`;
}

function secs(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** Counts by name as "name xN; ...", or "none". */
function counted(counts) {
  if (!Object.keys(counts).length) return "none";
  return Object.entries(counts)
    .map(([k, v]) => `${k} x${v}`)
    .join("; ");
}

function sessionLines(s) {
  const out = [`sessions: ${s.sessions.length}`];
  for (const session of s.sessions)
    out.push(
      `  ${session.session}  ${session.project}  ${session.first} .. ${session.last}${session.stopped ? " (stopped)" : ""}`,
    );
  return out;
}

function eventLines(s) {
  const out = ["events:"];
  for (const [kind, e] of Object.entries(s.events).sort()) {
    const l = s.latency[kind];
    out.push(
      `  ${kind.padEnd(24)} sent ${e.sent}, filtered ${e.filtered}, error ${e.error}${l ? `; median ${secs(l.median_ms)}, worst ${secs(l.worst_ms)}` : ""}`,
    );
  }
  return out;
}

function apiLines(s) {
  const out = [`API: lowest rate limit left ${s.api.min_rate_remaining ?? "unknown"}`];
  for (const [session, r] of Object.entries(s.api.requests_by_session))
    out.push(`  ${session}: ${r.ok} counted, ${r.not_modified} free (304), ${r.other} other`);
  out.push("GitHub requests per hour, per session (a quiet PR should stay under 30, a busy one under 150):");
  for (const [session, r] of Object.entries(s.api.requests_per_hour)) {
    out.push(
      `  ${session}: ${r.per_hour} requests/hour (${r.requests} in ${r.hours} h; ${r.counted} counted against the rate limit)${r.per_hour > 150 ? "  OVER 150" : ""}`,
    );
  }
  return out;
}

function troubleLines(s, gapMinutes) {
  const out = [
    `API errors: ${counted(s.errors)}`,
    `setup problems: ${counted(s.problems)}`,
    `events that could not be sent: ${s.send_errors.length}`,
    `sessions started without the channel flag (channel_inactive): ${s.channel_inactive.sessions}`,
    `gaps over ${gapMinutes} min: ${s.gaps.length}`,
    `ended without a stop record: ${s.ended_without_stop.length}`,
  ];
  for (const e of s.ended_without_stop) out.push(`  ${e.session} ${e.project}: last record ${e.last}`);
  for (const g of s.gaps) out.push(`  ${g.session} ${g.project}: ${g.from} .. ${g.to} (${g.minutes} min)`);
  return out;
}

function missLine(m) {
  const run = m.run_id ? ` run ${m.run_id} "${m.workflow}"` : "";
  return `  MISS ${m.kind} ${m.repo}#${m.pr}${run}${m.state ? ` ${m.state}` : ""} at ${m.github_at}`;
}

function githubLines(github) {
  const flips = github.overtaken_base_flips ?? [];
  const out = [
    `GitHub check: ${github.checked_prs} PR(s), ${github.misses.length} miss(es), ${github.superseded} superseded failure(s) rightly not sent, ${github.overtaken ?? 0} overtaken before a look could see them, ${github.requests ?? "?"} GitHub request(s); not checked: ${github.not_checked}`,
    `base flips overtaken: ${flips.length}`,
  ];
  for (const f of flips) {
    out.push(
      `  ${f.repo}@${f.base} ${f.kind} ${f.at}, undone ${f.undone_at} (${f.seconds} s; next base read ${f.next_read_s} s)`,
    );
  }
  return [...out, ...github.misses.map(missLine)];
}

/** The summary as the lines a person reads. */
export function renderText(s, gapMinutes) {
  const out = [
    `runners.io channel event log, ${s.window.since} to ${s.window.until}: ${s.window.records} records`,
    ...sessionLines(s),
    ...eventLines(s),
    ...apiLines(s),
    ...troubleLines(s, gapMinutes),
    ...(s.github ? githubLines(s.github) : []),
  ];
  return `${out.map(printable).join("\n")}\n`;
}

/** The summary as JSON, with a final newline. */
export function renderJson(summary) {
  return `${printableJson(summary)}\n`;
}
