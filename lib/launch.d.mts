/** Whether the session opted the channel in. `unknown` when the launching command line cannot be read. */
export type LaunchState = "on" | "off" | "headless" | "unknown";

/** The state one Claude Code command line gives. Only its options are read, never the prompt. */
export function parseLaunch(args: string): { state: Exclude<LaunchState, "unknown"> };

/** Walks up from `pid`, through shells only, to the claude process and reads its flags. */
export function findLaunch(
  pid?: number,
  ps?: (pid: number) => { ppid: number; args: string } | null,
): { state: LaunchState; claudePid?: number };

/** One process's parent and command line from ps (by its absolute path); null on Windows; throws with no ps on PATH. */
export function psRow(
  pid: number,
  options?: { platform?: string; env?: Record<string, string | undefined> },
): { ppid: number; args: string } | null;

/** Whether the channel should poll: only where a pushed event can arrive, or where it cannot tell. */
export function pollsIn(state: LaunchState): boolean;

/** One word for a POSIX shell (the default) or fish: bare when safe, else single-quoted. */
export function shellWord(s: string, shell?: string): string;

/** The flags that start this plugin's channel, as shell words. */
export function channelFlags(pluginRoot: string, shell?: string): string[];

/** A Claude Code session id. Anything else is never put into a command. */
export const SESSION_ID: RegExp;

/** The relaunch instruction, the same words wherever it is said. */
export function relaunchSentence(sessionId?: string | null): string;
