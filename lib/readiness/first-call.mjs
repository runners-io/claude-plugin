// @ts-check
// What GitHub answered on the channel's calls: written by the channel, read at the next launch. The record holds
// kinds, counts and times only: no token, no repository or organisation name, no response body.
import { stateRoot } from "../paths.mjs";
import { readGhHosts } from "./gh-hosts.mjs";
import { loginHost, sayable, signInFix, tokenVariable, USERS_COMMAND } from "./host.mjs";
import { FORK_LABEL, found, ready, unknown } from "./rows.mjs";
import { isKey, projectKey, readJson, writeJson } from "./store.mjs";

/** @typedef {import("../paths.mjs").Env} Env */
/** @typedef {import("./rows.mjs").Row} Row */
/** @typedef {{ n: number, first: number, last: number, source?: "env" | "gh", owners?: string[] }} Entry */
/** @typedef {Record<string, Entry>} Kinds */
/** @typedef {{ kinds: Kinds, projects: Record<string, Kinds> }} FirstCallRecord */
/**
 * What a row for GitHub's answer is made from. `rest` is the row of a check with no refusal on record.
 *
 * @typedef {object} Answered
 * @property {Env} env
 * @property {string} platform
 * @property {string} host
 * @property {Kinds} kinds
 * @property {Kinds} mine
 * @property {string | null} tokenVar
 * @property {(id: string, label: string) => Row} rest
 */

/** What GitHub answered is believed this long, in ms. An older record says nothing about the login as it is now. */
export const FIRST_CALL_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** `ok` is a good answer and the rest are refusals. `fork` is about one project, so it is filed under its key. */
export const FIRST_CALL_KINDS = ["ok", "token_rejected", "cert_error", "no_repo_scope", "sso", "forbidden", "fork"];

const FIRST_CALL_FILE = "first-call.json";
/** A record dated further ahead of this machine's clock than this (ms) is not believed. */
const CLOCK_SKEW_MS = 60_000;
const PER_PROJECT = new Set(["fork"]);
const MAX_PROJECTS = 100;
const MAX_OWNERS = 20;

/**
 * Whether a value is a number that can be counted with.
 *
 * @param {unknown} x
 * @returns {x is number}
 */
const isNumber = (x) => typeof x === "number" && Number.isFinite(x);

/**
 * One kind's entry as it may be believed, or null: numbers only, not from the future, not older than a week.
 *
 * @param {unknown} raw
 * @param {number} now
 * @returns {Entry | null}
 */
function entryOf(raw, now) {
  if (!raw || typeof raw !== "object") return null;
  const { n, first, last, source, owners } = /** @type {Record<string, unknown>} */ (raw);
  if (!(isNumber(n) && isNumber(first) && isNumber(last))) return null;
  if (last - now > CLOCK_SKEW_MS || now - last > FIRST_CALL_MAX_AGE_MS) return null;
  return {
    n: Math.max(1, Math.floor(n)),
    first,
    last,
    ...(source === "env" || source === "gh" ? { source } : {}),
    ...(Array.isArray(owners)
      ? { owners: owners.filter((o) => typeof o === "string" && isKey(o)).slice(0, MAX_OWNERS) }
      : {}),
  };
}

/**
 * The known kinds of a raw record that `allowed` lets through.
 *
 * @param {unknown} raw
 * @param {number} now
 * @param {(kind: string) => boolean} allowed
 * @returns {Kinds}
 */
function kindsOf(raw, now, allowed) {
  /** @type {Kinds} */
  const out = {};
  const given = /** @type {Record<string, unknown> | null | undefined} */ (raw);
  for (const kind of FIRST_CALL_KINDS) {
    if (!allowed(kind)) continue;
    const e = entryOf(given?.[kind], now);
    if (e) out[kind] = e;
  }
  return out;
}

/**
 * The record as it stands: only known kinds, only numbers and the two source words, nothing older than a week.
 *
 * @param {Env} [env]
 * @param {number} [now]
 * @returns {FirstCallRecord}
 */
export function readFirstCall(env = process.env, now = Date.now()) {
  const raw = readJson(stateRoot(env), FIRST_CALL_FILE);
  /** @type {Record<string, Kinds>} */
  const projects = {};
  for (const [key, value] of Object.entries(raw?.projects && typeof raw.projects === "object" ? raw.projects : {})) {
    if (!isKey(key)) continue;
    const kinds = kindsOf(value, now, (k) => PER_PROJECT.has(k));
    if (Object.keys(kinds).length) projects[key] = kinds;
  }
  return { kinds: kindsOf(raw?.kinds, now, (k) => !PER_PROJECT.has(k)), projects };
}

/**
 * Writes the record, keeping the projects answered about most lately. false: not written.
 *
 * @param {Env} env
 * @param {FirstCallRecord} record
 * @returns {boolean}
 */
function writeFirstCall(env, record) {
  const keep = Object.entries(record.projects)
    .sort(
      (a, b) =>
        Math.max(...Object.values(b[1]).map((e) => e.last)) - Math.max(...Object.values(a[1]).map((e) => e.last)),
    )
    .slice(0, MAX_PROJECTS);
  return writeJson(stateRoot(env), FIRST_CALL_FILE, { v: 1, kinds: record.kinds, projects: Object.fromEntries(keep) });
}

/**
 * Notes one answer from GitHub. `source` is where the token came from (`env` or `gh`); `owner` is an ownerKey, for a
 * refusal that is about one organisation; `project` a projectKey, for the per-project kinds. false: not written.
 *
 * @param {Env} env
 * @param {string} kind
 * @param {{ source?: string, owner?: string, project?: string, now?: number }} [options]
 * @returns {boolean}
 */
export function recordFirstCall(env, kind, { source, owner, project, now = Date.now() } = {}) {
  if (!FIRST_CALL_KINDS.includes(kind)) return false;
  const record = readFirstCall(env, now);
  let slot = record.kinds;
  if (PER_PROJECT.has(kind)) {
    if (!project || !isKey(project)) return false;
    record.projects[project] ??= {};
    slot = record.projects[project];
  }
  const was = slot[kind];
  const owners = [...new Set([...(was?.owners ?? []), ...(owner && isKey(owner) ? [owner] : [])])].slice(-MAX_OWNERS);
  slot[kind] = {
    n: (was?.n ?? 0) + 1,
    first: was?.first ?? now,
    last: now,
    ...(source === "env" || source === "gh" ? { source } : {}),
    ...(owners.length ? { owners } : {}),
  };
  return writeFirstCall(env, record);
}

/**
 * Takes one kind out of a slot. With `owner`, a kind that lists owners loses only that one, and goes when none is
 * left. false: nothing changed.
 *
 * @param {Kinds | undefined} slot
 * @param {string} kind
 * @param {string | undefined} owner
 * @returns {boolean}
 */
function forget(slot, kind, owner) {
  const was = slot?.[kind];
  if (!slot || !was) return false;
  if (!(owner && was.owners?.length)) {
    delete slot[kind];
    return true;
  }
  if (!was.owners.includes(owner)) return false;
  const left = was.owners.filter((o) => o !== owner);
  if (left.length) slot[kind] = { ...was, owners: left };
  else delete slot[kind];
  return true;
}

/**
 * Takes kinds off the record, because GitHub has since answered well. With `owner`, a kind that lists owners loses
 * only that one, and goes when none is left. false: nothing changed, or not written.
 *
 * @param {Env} env
 * @param {readonly string[]} kinds
 * @param {{ owner?: string, project?: string, now?: number }} [options]
 * @returns {boolean}
 */
export function clearFirstCall(env, kinds, { owner, project, now = Date.now() } = {}) {
  const record = readFirstCall(env, now);
  let changed = false;
  for (const kind of kinds) {
    const slot = PER_PROJECT.has(kind) ? record.projects[project ?? ""] : record.kinds;
    if (forget(slot, kind, owner)) changed = true;
  }
  for (const [key, value] of Object.entries(record.projects))
    if (!Object.keys(value).length) delete record.projects[key];
  return changed ? writeFirstCall(env, record) : false;
}

// ---- the rows ---------------------------------------------------------------------------------------------------

/** @type {(a: Answered) => Row} */
function loginAccepted({ env, platform, host, kinds, tokenVar, rest }) {
  const id = "token_rejected";
  const label = "GitHub accepts the login";
  // A refusal older than gh's last sign-in was of the login before it.
  const rejected = kinds.token_rejected;
  const signedInSince = rejected?.source === "gh" && (readGhHosts(env, platform).changedAt ?? 0) > rejected.last;
  if (!rejected || signedInSince) return rest(id, label);
  const fromEnv = rejected.source === "env" && tokenVar;
  return found(
    id,
    label,
    "blocks",
    fromEnv
      ? `GitHub refused the token in ${tokenVar} (expired or revoked), so CI can't be read.`
      : "GitHub refused gh's login (expired or revoked), so CI can't be read. Ask me to help you sign in again.",
    fromEnv
      ? `The token in ${tokenVar} was refused (never print it). The user replaces it, or starts Claude Code without the variable (\`env -u ${tokenVar} claude\`) so gh's own login is used.`
      : signInFix(host),
  );
}

/** @type {(a: Answered) => Row} */
function certificateVerifies({ kinds, rest }) {
  const id = "cert_error";
  const label = "GitHub's certificate verifies";
  if (!kinds.cert_error) return rest(id, label);
  return found(
    id,
    label,
    "blocks",
    "GitHub's certificate couldn't be verified (a network that inspects HTTPS, most likely), so CI can't be read.",
    "A company network that inspects HTTPS signs with its own root certificate, which Node does not know. The user sets `NODE_EXTRA_CA_CERTS` to that certificate's file " +
      "(PEM; their IT team has it) in the environment Claude Code starts from, then restarts Claude Code. Never suggest turning certificate checks off.",
  );
}

/** @type {(a: Answered) => Row} */
function repoScope({ host, kinds, rest }) {
  const id = "no_repo_scope";
  const label = "gh's login can see private repositories (the repo scope)";
  if (!kinds.no_repo_scope) return rest(id, label);
  return found(
    id,
    label,
    "degrades",
    "gh's login has no repo scope, so pull requests in private repositories can't be seen; public ones work.",
    `Adding the scope opens a browser, so it ${USERS_COMMAND}: \`! gh auth refresh --hostname ${host} --scopes repo\`.`,
  );
}

/** @type {(a: Answered) => Row} */
function singleSignOn({ kinds, rest }) {
  const id = "sso";
  const label = "the login is authorised for the organisation's single sign-on";
  if (!kinds.sso) return rest(id, label);
  return found(
    id,
    label,
    "degrades",
    "GitHub refused a read because the login isn't authorised for an organisation's single sign-on (SSO).",
    "The user authorises the login for that organisation in a browser. gh prints the organisation's authorisation link when a read is refused: run a gh read in that " +
      "repository (for example `gh pr list`) and give the user the link it prints to open. Never ask for a token.",
  );
}

/** @type {(a: Answered) => Row | null} */
function tokenCanRead({ kinds, tokenVar }) {
  if (!(kinds.forbidden && kinds.forbidden.source === "env" && tokenVar)) return null;
  return found(
    "token_env",
    "the token variable's token can read CI",
    "degrades",
    `GitHub refused some CI reads made with the token in ${tokenVar}; gh's own login is not being used.`,
    `The token in ${tokenVar} lacks access (never print it). The user either starts Claude Code without the variable (\`env -u ${tokenVar} claude\`), so gh's own login is used, ` +
      "or gives the token read access to the repository's Actions and pull requests.",
  );
}

/** @type {(a: Answered) => Row | null} */
function forkReported({ mine }) {
  if (!mine.fork) return null;
  return {
    ...ready("fork", FORK_LABEL),
    why: "GitHub says this repository is a fork: the branch's pull request is looked for on the repository it was forked from first, then in this one",
  };
}

/** The first-call checks, in the order they are listed. The last two give a row only when there is something to say. */
const ANSWERS = [loginAccepted, certificateVerifies, repoScope, singleSignOn, tokenCanRead, forkReported];

/**
 * Rows for what GitHub last answered (the first-call checks), from the record the channel keeps. A check is ready only
 * when GitHub has answered well since; with no answer on record it is unknown, never a guess.
 *
 * @param {Partial<FirstCallRecord> | null | undefined} record
 * @param {{ env?: Env, projectDir?: string, platform?: string }} [options]
 * @returns {Row[]}
 */
export function firstCallRows(
  record,
  { env = process.env, projectDir = env.CLAUDE_PROJECT_DIR || process.cwd(), platform = process.platform } = {},
) {
  const host = sayable(loginHost(env));
  const kinds = record?.kinds ?? {};
  const answered = Boolean(kinds.ok);
  /** @type {Answered} */
  const from = {
    env,
    platform,
    host,
    kinds,
    mine: record?.projects?.[projectKey(projectDir)] ?? {},
    tokenVar: tokenVariable(env, host),
    rest: (id, label) => (answered ? ready(id, label) : unknown(id, label, "GitHub has not been asked yet")),
  };
  /** @type {Row[]} */
  const rows = [];
  for (const answer of ANSWERS) {
    const row = answer(from);
    if (row) rows.push(row);
  }
  return rows;
}
