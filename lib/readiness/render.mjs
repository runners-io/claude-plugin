// @ts-check
// How rows are put to people: the doctor's table, and what a launch says (one line for the user, the rest for Claude).
import { findings } from "./rows.mjs";
import { DECLINE_FOR_MS, OPT_OUT } from "./setup-state.mjs";

/** @typedef {import("./rows.mjs").Row} Row */
/** @typedef {import("./setup-state.mjs").SetupState} SetupState */
/**
 * @typedef {object} NoticeOptions
 * @property {Partial<SetupState>} [state] What was said and declined before.
 * @property {boolean} [optOut] Whether the offers are switched off.
 * @property {boolean} [canRemember] Whether a once-only item can be noted as said.
 * @property {string} [pluginRoot] The plugin's folder, for the decline command.
 * @property {string} [project] The project's key.
 * @property {number} [now]
 */

const WORDS = { ready: "ready    ", not_ready: "NOT READY", unknown: "unknown  ", skipped: "skipped  " };

/**
 * Every check on a line of its own: what the doctor skill and the channel's `status` command print. A `NOT READY` line
 * carries its effect and the check's id, which is what `decline` takes.
 *
 * @param {readonly Row[]} rows
 * @returns {string}
 */
export function renderTable(rows) {
  return rows
    .map((r) => {
      if (r.state === "not_ready")
        return `  ${WORDS.not_ready}  ${r.label} [${r.effect}; ${r.id}]: ${r.line} Fix: ${r.fix}`;
      return `  ${WORDS[r.state]}  ${r.label}${r.why ? ` (${r.why})` : ""}`;
    })
    .join("\n");
}

/**
 * One POSIX shell word: bare when safe, else single-quoted.
 *
 * @param {unknown} s
 * @returns {string}
 */
function word(s) {
  const text = String(s);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

/** @type {(f: Row) => boolean} */
const onceOnly = (f) => f.effect === "info" || f.once === true;

/**
 * What Claude is told when nothing is offered: the line was shown, and why no fix is to be offered.
 *
 * @param {string} line
 * @param {boolean} optOut
 * @returns {string}
 */
function offersOffContext(line, optOut) {
  return (
    `${line} The user has been shown this line. Offers are off (${optOut ? `${OPT_OUT}=1` : "the user said no earlier"}): do not offer a fix and do not repeat the line ` +
    "unless the user asks. /runners-io:doctor lists every check."
  );
}

/**
 * What Claude is told with something to offer: every problem, its fix, and the rules for offering.
 *
 * @param {string} line
 * @param {readonly Row[]} offered
 * @param {string | undefined} pluginRoot
 * @returns {string}
 */
function offerContext(line, offered, pluginRoot) {
  const items = offered.map(
    (f) => `- [${f.effect}] (${f.id}) ${f.line} ${f.effect === "info" ? "No action:" : "Fix to offer:"} ${f.fix}`,
  );
  const fixable = offered.filter((f) => f.effect !== "info" && f.once !== true);
  const decline = pluginRoot
    ? `run \`node ${word(`${pluginRoot}/hooks/readiness.mjs`)} decline <the ids in brackets>\`, which records it so the fix is not offered again for 7 days, and `
    : "";
  return [
    `runners.io plugin setup checks: ${offered.length === 1 ? "one thing" : `${offered.length} things`} on this machine ${offered.length === 1 ? "needs" : "need"} attention. ` +
      `The user has been shown this line only: "${line}"`,
    ...items,
    fixable.length
      ? "How to offer: once in this session, early and at a natural moment (never in the middle of a task), offer the fix for the first item that has one, and say that the others exist. " +
        "Ask first, and change nothing without a yes. Installs follow the /runners-io:setup-github skill's rules. A command that needs sudo, an administrator prompt, a browser or a " +
        "one-time code is the user's to run: give it to them to type in the prompt as `! <command>`. Never ask for a token, never print one, and never put one on a command line. " +
        "After a fix, run /runners-io:doctor and confirm that its line now reads ready. " +
        `If the user says no, ${decline}do not offer it again in this session.`
      : "None of these needs a fix: mention one only where it explains something the user is asking about, and do not repeat it.",
  ].join("\n");
}

/**
 * What a launch says about these rows, or null when there is nothing to say: `line` for the user (one line, the most
 * serious problem), `context` for Claude (every problem and the fix to offer), `said` the once-only ids just said.
 * An `info` or `once` item is said once per project, and not at all when `canRemember` is false. A declined fix and
 * its line stay unsaid for DECLINE_FOR_MS. A blocker's line is always shown, with `optOut` too.
 *
 * @param {readonly Row[]} rows
 * @param {NoticeOptions} [options]
 * @returns {{ line: string, context: string, said: string[] } | null}
 */
export function setupNotice(
  rows,
  {
    state = { declined: {}, said: {} },
    optOut = false,
    canRemember = true,
    pluginRoot,
    project = "",
    now = Date.now(),
  } = {},
) {
  /** @type {(id: string) => boolean} */
  const declined = (id) => {
    const at = state.declined?.[id];
    return typeof at === "number" && now - at >= 0 && now - at < DECLINE_FOR_MS;
  };
  const shown = findings(rows).filter((f) => {
    if (f.effect === "blocks") return true;
    if (optOut || declined(f.id)) return false;
    if (onceOnly(f)) return canRemember && state.said?.[project]?.[f.id] === undefined;
    return true;
  });
  if (!shown.length) return null;
  const offered = optOut ? [] : shown.filter((f) => !declined(f.id));
  const more = shown.length - 1;
  const line = `runners.io: ${shown[0].line}${more > 0 ? ` (${more} more: /runners-io:doctor lists ${more === 1 ? "it" : "them"}.)` : ""}`;
  if (!offered.length) return { line, context: offersOffContext(line, optOut), said: [] };
  return {
    line,
    context: offerContext(line, offered, pluginRoot),
    said: canRemember ? offered.filter(onceOnly).map((f) => f.id) : [],
  };
}
