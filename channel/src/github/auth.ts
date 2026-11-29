/**
 * Reading the GitHub login. It is whatever the GitHub CLI holds (`gh auth token`), or GH_TOKEN / GITHUB_TOKEN when
 * the user has set one.
 *
 * The token is read through execFile (no shell, fixed argv, gh by its absolute path), kept in memory only, and never
 * logged: log.ts masks GitHub token shapes as well as bearer headers.
 */
import { loginHost } from "../../../lib/github-names.mjs";
import { findProgram } from "../../../lib/programs.mjs";
import { run } from "../../../lib/run.mjs";
import { fakeGitHubAllowed, isLoopback } from "../config.ts";
import type { GhAuth } from "./types.ts";

/** What one run of a program gave: its exit code and its standard output. */
export interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  /** `ENOENT` when gh is not on PATH. */
  readonly errorCode?: string;
}

/** Runs a program with a fixed argument list and no shell. */
export type Runner = (command: string, args: readonly string[]) => Promise<RunResult>;

/** An environment as the login and the refusals read it. */
export type Env = Record<string, string | undefined>;

/** How long one `gh` command may take before it is given up on. */
const GH_TIMEOUT_MS = 10_000;
/** A token is re-read from gh this often, so a `gh auth login` as another account is picked up. */
const TOKEN_TTL_MS = 5 * 60_000;

/**
 * Runs a program by its absolute path from PATH (lib/programs.mjs), never by its bare name: the channel's working
 * folder is the session's repository, and a file named gh in it must never be the one asked for the token.
 * A name PATH does not hold is ENOENT.
 */
export const runCommand: Runner = async (command, args) => {
  const program = findProgram(command);
  if (!program) return { code: null, stdout: "", errorCode: "ENOENT" };
  const outcome = await run(program, args, { timeoutMs: GH_TIMEOUT_MS });
  if (outcome.ok) return { code: 0, stdout: outcome.stdout };
  return { code: outcome.code, stdout: outcome.stdout, errorCode: outcome.errorCode };
};

/**
 * The environment variables whose token serves `host`, in the order gh reads them. The enterprise variables name no
 * host of their own, so they are used only when GH_HOST is the address's host.
 */
export function tokenVariables(host: string, env: Env): readonly string[] {
  if (host === "github.com") return ["GH_TOKEN", "GITHUB_TOKEN"];
  const enterpriseHost = (env.GH_HOST ?? "").trim().toLowerCase();
  return enterpriseHost === host.toLowerCase() ? ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] : [];
}

/**
 * The token for the API address's host, the way gh picks it: the host's environment variables, then gh's login.
 * A real token never follows an address the environment chose. Under RUNNERS_IO_TEST_FAKE_GITHUB=1 a local address
 * gets RUNNERS_IO_TEST_GITHUB_TOKEN and nothing else, so the user's token is never sent in clear text to a local port.
 */
export async function readGhAuth(
  env: Env = process.env,
  run: Runner = runCommand,
  apiBase = "https://api.github.com",
): Promise<GhAuth> {
  if (isLoopback(new URL(apiBase).hostname) && fakeGitHubAllowed(env)) {
    const value = env.RUNNERS_IO_TEST_GITHUB_TOKEN?.trim();
    return value ? { kind: "ok", token: value, source: "env" } : { kind: "signed_out" };
  }
  const host = loginHost(apiBase);
  for (const name of tokenVariables(host, env)) {
    const value = env[name]?.trim();
    if (value) return { kind: "ok", token: value, source: "env" };
  }
  const result = await run("gh", ["auth", "token", "--hostname", host]);
  if (result.errorCode === "ENOENT") return { kind: "not_installed" };
  const token = result.stdout.trim();
  if (result.code !== 0 || !token) return { kind: "signed_out" };
  return { kind: "ok", token, source: "gh" };
}

/** The login as last read, kept in memory and read again when it is old, unusable or asked for afresh. */
export class CachedLogin {
  private held: { value: GhAuth; at: number } | null = null;
  private readonly readAuth: () => Promise<GhAuth>;

  constructor(readAuth: () => Promise<GhAuth>) {
    this.readAuth = readAuth;
  }

  /** The login as it stands now, and whether this call read it again. */
  async read(fresh = false): Promise<{ auth: GhAuth; reread: boolean }> {
    const held = this.held;
    if (!fresh && held && held.value.kind === "ok" && Date.now() - held.at <= TOKEN_TTL_MS) {
      return { auth: held.value, reread: false };
    }
    const next = { value: await this.readAuth(), at: Date.now() };
    this.held = next;
    return { auth: next.value, reread: true };
  }
}
