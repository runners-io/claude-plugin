// @ts-check
// The SessionStart hook's setup notice: the launch checks (lib/checks/, local, no network call), what GitHub last
// answered on the channel's calls, and what was already said or declined, put together into what to say now.
import { isAbsolute } from "node:path";

import { launchChecks } from "../checks/index.mjs";
import { stateRoot } from "../paths.mjs";
import { firstCallRows, readFirstCall } from "./first-call.mjs";
import { setupNotice } from "./render.mjs";
import { findings, mergeRows } from "./rows.mjs";
import { markSaid, OPT_OUT, readSetupState } from "./setup-state.mjs";
import { projectKey } from "./store.mjs";

/**
 * The SessionStart hook's whole path: the launch checks, what GitHub last answered, what was already said or declined.
 * null on a machine that is ready, and whenever there is nothing new to say.
 *
 * @param {{ cwd?: unknown } | null | undefined} input
 * @param {import("../paths.mjs").Env} [env]
 * @param {{ platform?: string, now?: number, pluginRoot?: string, launchState?: string }} [options]
 * @returns {Promise<{ line: string, context: string } | null>}
 */
export async function setupFor(
  input,
  env = process.env,
  { platform = process.platform, now = Date.now(), pluginRoot = env.CLAUDE_PLUGIN_ROOT, launchState } = {},
) {
  const cwd = input && typeof input.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : process.cwd();
  const projectDir = env.CLAUDE_PROJECT_DIR && isAbsolute(env.CLAUDE_PROJECT_DIR) ? env.CLAUDE_PROJECT_DIR : cwd;
  const launch = await launchChecks({ env, projectDir, platform, launchState });
  const rows = mergeRows(launch, firstCallRows(readFirstCall(env, now), { env, projectDir, platform }));
  if (!findings(rows).length) return null;
  const root = stateRoot(env);
  const canRemember = root !== null && !launch.some((r) => r.id === "data_dir" && r.folders?.includes(root));
  const project = projectKey(projectDir);
  const notice = setupNotice(rows, {
    state: canRemember ? readSetupState(env) : undefined,
    optOut: env[OPT_OUT] === "1",
    canRemember,
    pluginRoot,
    project,
    now,
  });
  if (!notice) return null;
  if (notice.said.length) markSaid(env, project, notice.said, now);
  return { line: notice.line, context: notice.context };
}
