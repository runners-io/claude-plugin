// @ts-check
// The plugin's own folders: what it remembers between sessions is kept there.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { cacheRoot, stateRoot } from "../paths.mjs";
import { found, ready } from "../readiness/rows.mjs";
import { OPT_OUT } from "../readiness/setup-state.mjs";

/** @typedef {import("./facts.mjs").Check} Check */

/** How many characters of a path a message shows. */
const MAX_PATH_SHOWN = 200;

/**
 * A path for one line of text: no control character, and not endless.
 *
 * @param {string} path
 * @returns {string}
 */
function onOneLine(path) {
  return String(path)
    .replace(/[\u0000-\u001f\u007f]/g, "?")
    .slice(0, MAX_PATH_SHOWN);
}

/**
 * Whether a file can be written in the folder: it is made if missing, a file is written and taken away again.
 *
 * @param {string} dir
 * @returns {boolean}
 */
function writable(dir) {
  const probe = join(dir, `.writable-${process.pid}`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(probe, "", { mode: 0o600 });
    rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** @type {Check} The state and cache folders, and the one Claude Code gives the plugin. */
export const foldersWritable = {
  id: "data_dir",
  label: "the plugin's data folders can be written",
  needs: [],
  run({ env }, label) {
    const pluginData = env.CLAUDE_PLUGIN_DATA && isAbsolute(env.CLAUDE_PLUGIN_DATA) ? [env.CLAUDE_PLUGIN_DATA] : [];
    const folders = /** @type {string[]} */ ([stateRoot(env), cacheRoot(env), ...pluginData].filter(Boolean));
    const refused = folders.filter((dir) => !writable(dir));
    if (!refused.length) return ready("data_dir", label);
    return found(
      "data_dir",
      label,
      "degrades",
      `the plugin can't write its data folder (${onOneLine(refused[0])}), so what it remembers between sessions is off; reading CI still works.`,
      `Say which folder it is (${refused.map(onOneLine).join(", ")}) and what is off without it: repository scopes, GitHub reads shared between sessions, and remembered answers such as a no to an offer. ` +
        `Making the folder writable is the user's to do. While it is not, a no cannot be remembered: \`${OPT_OUT}=1\` in the environment turns these offers off.`,
      { folders: refused },
    );
  },
};
