// @ts-check
// The one place the plugin starts another program: no shell, a fixed list of arguments, and a time limit. The caller
// passes the program's absolute path (programs.mjs), never a bare name.
import { execFile, execFileSync } from "node:child_process";

/**
 * @typedef {object} RunOptions
 * @property {number} timeoutMs How long the program may take before it is stopped.
 * @property {NodeJS.ProcessEnv} [env] Its environment. Default: this process's.
 * @property {number} [maxBuffer] The most output that is read, in bytes. Default: Node's.
 */

/**
 * @typedef {object} RunOutcome
 * @property {boolean} ok Whether it ran and exited with status 0.
 * @property {number | null} code Its exit status, or null when it did not exit by itself.
 * @property {string | undefined} errorCode Why it could not be started (ENOENT, EACCES), when that is why.
 * @property {boolean} timedOut Whether it was stopped at the time limit.
 * @property {string} stdout What it printed.
 */

/**
 * Runs a program and answers with what happened. Never throws and never rejects.
 *
 * @param {string} program
 * @param {readonly string[]} args
 * @param {RunOptions} options
 * @returns {Promise<RunOutcome>}
 */
export function run(program, args, { timeoutMs, env, maxBuffer }) {
  return new Promise((resolve) => {
    /** @type {import("node:child_process").ExecFileOptionsWithStringEncoding} */
    const options = {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
      env,
      ...(maxBuffer === undefined ? {} : { maxBuffer }),
    };
    /** @type {(error: import("node:child_process").ExecFileException | null, stdout: string, stderr: string) => void} */
    const done = (error, stdout) => {
      const code = error?.code;
      resolve({
        ok: !error,
        code: !error ? 0 : typeof code === "number" ? code : null,
        errorCode: typeof code === "string" ? code : undefined,
        timedOut: Boolean(error?.killed),
        stdout: String(stdout ?? ""),
      });
    };
    execFile(program, [...args], options, done);
  });
}

/**
 * Runs a program and waits for it: what it printed. Throws when it fails or passes the time limit. For a hook, which
 * must answer before it exits.
 *
 * @param {string} program
 * @param {readonly string[]} args
 * @param {{ timeoutMs: number }} options
 * @returns {string}
 */
export function runSync(program, args, { timeoutMs }) {
  return execFileSync(program, [...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "ignore"],
  });
}
