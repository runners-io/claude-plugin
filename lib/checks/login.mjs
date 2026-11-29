// @ts-check
// The login GitHub is read with: gh's own, a token variable in its place, and which of gh's accounts is active.
import { signInFix } from "../readiness/host.mjs";
import { found, ready, skipped, unknown } from "../readiness/rows.mjs";

/** @typedef {import("./facts.mjs").Check} Check */

/** @type {Check} gh's stored login for the host. A token variable stands in for it. */
export const ghSignedIn = {
  id: "gh_signed_out",
  label: ({ hostSaid }) => `gh is signed in to ${hostSaid}`,
  needs: ["gh_missing"],
  run({ stored, signedIn, tokenVar, hostSaid }, label) {
    if (stored?.timedOut) return unknown("gh_signed_out", label, "gh did not answer in time");
    if (signedIn) return ready("gh_signed_out", label);
    if (tokenVar) return skipped("gh_signed_out", label, `the token in ${tokenVar} is used`);
    return found(
      "gh_signed_out",
      label,
      "blocks",
      `the GitHub CLI isn't signed in to ${hostSaid}, so CI can't be read. Ask me to help you sign in.`,
      signInFix(hostSaid),
    );
  },
};

/** @type {Check} A token variable in place of gh's own login. */
export const noTokenVariable = {
  id: "token_env",
  label: "no token variable takes the place of gh's login",
  needs: [],
  run({ tokenVar, signedIn }, label) {
    if (!(tokenVar && signedIn)) return ready("token_env", label);
    return found(
      "token_env",
      label,
      "degrades",
      `${tokenVar} is set, so GitHub is read with that token and not with gh's own login.`,
      `Say which variable is in use (${tokenVar}; never print its value). Nothing needs doing while CI is read without trouble. If a private ` +
        "repository is not found or CI reads are refused, the token lacks access: the user either starts Claude Code without the variable " +
        `(\`env -u ${tokenVar} claude\`), or gives the token read access to the repository's Actions and pull requests.`,
      { once: true, tokenVar },
    );
  },
};

/** @type {Check} Several gh accounts for the host: CI is read as the active one. */
export const oneAccount = {
  id: "several_accounts",
  label: "gh holds one account for the host",
  needs: ["gh_missing"],
  run({ ghHosts, host, hostSaid }, label) {
    const accounts = ghHosts.hosts[host.toLowerCase()] ?? { users: [], active: null };
    if (accounts.users.length <= 1) return ready("several_accounts", label);
    return found(
      "several_accounts",
      label,
      "degrades",
      `gh holds ${accounts.users.length} accounts for ${hostSaid}, and the plugin reads CI as the active one` +
        `${accounts.active ? ` (${accounts.active})` : ""}, which may not be the one your pull requests belong to.`,
      `Nothing needs doing when the active account is the right one. To change it, after a yes run \`gh auth switch --hostname ${hostSaid}\` ` +
        "(with `--user <login>` when there are more than two), then check with `gh auth status`.",
      { once: true },
    );
  },
};
