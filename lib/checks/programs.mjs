// @ts-check
// The programs the plugin runs: the GitHub CLI and git.
import { found, ready } from "../readiness/rows.mjs";

/** @typedef {import("./facts.mjs").Check} Check */

/**
 * How to install gh or git on a system, as Claude is to offer it.
 *
 * @param {"gh" | "git"} what
 * @param {string} platform
 * @returns {string}
 */
function installHint(what, platform) {
  const gh = what === "gh";
  if (platform === "darwin") {
    return gh
      ? "on macOS `brew install gh` when Homebrew is there (`brew --version`), else the installer at https://cli.github.com"
      : "on macOS `xcode-select --install` (it opens a dialog, so it is the user's to run as `! xcode-select --install`), or `brew install git`";
  }
  if (platform === "win32")
    return gh ? "on Windows `winget install --id GitHub.cli`" : "on Windows `winget install --id Git.Git`";
  return gh
    ? "on Debian or Ubuntu the apt steps at https://github.com/cli/cli/blob/trunk/docs/install_linux.md, on Fedora or RHEL `sudo dnf install gh`; " +
        "both need sudo, so they are the user's to run as `! <command>`"
    : "on Debian or Ubuntu `sudo apt-get install git`, on Fedora or RHEL `sudo dnf install git`; both need sudo, so they are the user's to run as `! <command>`";
}

/** @type {Check} The GitHub CLI: without it CI is read only when a token variable is set. */
export const ghInstalled = {
  id: "gh_missing",
  label: "the GitHub CLI (gh) is installed",
  needs: [],
  unmet: "gh is not installed",
  run({ gh, tokenVar, platform }, label) {
    if (gh) return ready("gh_missing", label);
    if (tokenVar) {
      return found(
        "gh_missing",
        label,
        "degrades",
        `the GitHub CLI (gh) isn't installed: CI is read with the token in ${tokenVar}, but Claude reads a failed job's log with gh.`,
        `Offer to install the GitHub CLI, asking first, by the /runners-io:setup-github skill's step 2 (${installHint("gh", platform)}).`,
      );
    }
    return found(
      "gh_missing",
      label,
      "blocks",
      "the GitHub CLI isn't installed, so CI can't be read. Ask me to set it up.",
      `Offer to install the GitHub CLI, asking first, by the /runners-io:setup-github skill's step 2 (${installHint("gh", platform)}). ` +
        "Then the user signs in (the skill's step 3).",
    );
  },
};

/** @type {Check} git: it says which repository and branch the session is on. */
export const gitInstalled = {
  id: "git_missing",
  label: "git is installed",
  needs: [],
  unmet: "git is not installed",
  run({ git, platform }, label) {
    if (git) return ready("git_missing", label);
    return found(
      "git_missing",
      label,
      "blocks",
      "git isn't installed, so the plugin can't tell which repository and branch you are on. Ask me to set it up.",
      `Offer to install git, asking first: ${installHint("git", platform)}. Confirm with \`git --version\`.`,
    );
  },
};
