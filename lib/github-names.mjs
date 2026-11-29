// @ts-check
// The names GitHub allows, and how they are read out of an address. A name that does not pass here is never put into a
// request path, a command or a sentence.

/** An owner: 1 to 39 letters, digits or hyphens, not starting with a hyphen. */
const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
/** A repository's name: 1 to 100 letters, digits, `.`, `_` or `-`. */
const NAME = "[A-Za-z0-9._-]{1,100}";

const REPO_NAME = new RegExp(`^${OWNER}/${NAME}$`);

/** A github.com remote: https (a login in it is not read), git@ or ssh://, with or without `.git`. */
const GITHUB_REMOTE = new RegExp(
  `^(?:https://(?:[^@/]+@)?github\\.com/|git@github\\.com:|ssh://git@github\\.com(?::22)?/)(${OWNER})/(${NAME}?)(?:\\.git)?/?$`,
);

/** A pull request's address on github.com, as source text: the owner, the name and the number are its three groups. */
export const PULL_URL = `https://github\\.com/(${OWNER})/(${NAME}?)/pull/(\\d{1,9})`;

/** `.` and `..` pass the pattern and are no repository: in a path they would name a folder above it. */
const isDots = (/** @type {string} */ name) => name === "." || name === "..";

/**
 * Whether `repo` is an `owner/name` GitHub allows.
 *
 * @param {unknown} repo
 * @returns {repo is string}
 */
export function isRepoName(repo) {
  return typeof repo === "string" && REPO_NAME.test(repo) && !isDots(repo.slice(repo.indexOf("/") + 1));
}

/**
 * `owner/name` for a github.com remote, else null.
 *
 * @param {unknown} url
 * @returns {string | null}
 */
export function repoOfRemote(url) {
  const match = GITHUB_REMOTE.exec(String(url ?? "").trim());
  return match && !isDots(match[2]) ? `${match[1]}/${match[2]}` : null;
}

/**
 * The GitHub host whose login is used for an API address: github.com for api.github.com, otherwise the address's own
 * host and port (GitHub Enterprise Server). The port is part of the host: another port on the same name can be another
 * server. Throws when `apiBase` is no address.
 *
 * @param {string} apiBase
 * @returns {string}
 */
export function loginHost(apiBase) {
  const host = new URL(apiBase).host;
  return host === "api.github.com" ? "github.com" : host;
}

/**
 * Whether a value is an id as GitHub gives one (a run's, a job's, a pull request's number): a safe positive integer.
 * An id goes into a `gh` command, so nothing else is let through.
 *
 * @param {unknown} value
 * @returns {value is number}
 */
export function isId(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
