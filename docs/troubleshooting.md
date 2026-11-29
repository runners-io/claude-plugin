# Troubleshooting

The setup checks, working behind a company proxy, and what to do when something does not work.

## Setup checks

At every launch the plugin checks whether your machine is ready for it. **A machine that is ready adds nothing to the
session.** When something is missing, you see one short line naming the most serious problem, and Claude is given the
whole list with the fix for each, to offer once, asking first. Nothing is installed or changed without your yes. A
command that needs `sudo`, a browser or a one-time code is handed to you to type as `! <command>`, and no token is
ever asked for.

The launch checks are local: no network call, and well under a second.

| check | effect | what Claude offers |
|---|---|---|
| Node.js missing or older than 20 | blocks | how to install it for your system (said by a small shell wrapper, since nothing else can run) |
| the GitHub CLI (`gh`) is not installed | blocks | to install it (the `setup-github` skill) |
| `gh` is not signed in, and no `GH_TOKEN` / `GITHUB_TOKEN` is set | blocks | `! gh auth login --hostname github.com --web --scopes repo`, for you to run |
| git is not installed | blocks | to install it |
| `NODE_TLS_REJECT_UNAUTHORIZED=0` is set | blocks | to unset it: with certificate checks off the plugin will not send your GitHub token. For a company's own root certificate, `NODE_EXTRA_CA_CERTS` |
| the repository is on GitHub Enterprise | degrades | `RUNNERS_IO_GITHUB_API` and `gh auth login --hostname <host>`, only for a host `gh` already has a login for or `GH_HOST` names; the branch's pull request is still not found by itself there |
| the repository is on github.com while `RUNNERS_IO_GITHUB_API` names another host | degrades, said once per project | nothing to install: a repository is only ever asked of its own host, so start Claude Code without the variable to watch it |
| the plugin's data folder cannot be written | degrades | which folder, and what is off without it |
| `GH_TOKEN` / `GITHUB_TOKEN` is set over `gh`'s own login | degrades, said once per project | which variable is in use, and what to do if reads are refused |
| `gh` holds several accounts | degrades, said once per project | `gh auth switch`, if the active one is the wrong one |
| `HTTPS_PROXY` names a proxy the plugin cannot use (a SOCKS proxy, or no address) | blocks | an `http://` or `https://` proxy, or GitHub's host in `NO_PROXY`: the plugin makes no request until then, rather than go round the proxy |
| Claude Code is started with the channel flag on Amazon Bedrock, Google Cloud's Agent Platform (Vertex AI) or Microsoft Foundry | degrades | nothing to install: Claude Code delivers no channel events there, so the flag brings none; `ci_status` still reads CI |
| Windows | degrades, said once per project | the plugin cannot read the launch there, or set up `claude-gh` |
| Claude Code is set to Bedrock, Vertex AI or Foundry (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_MANTLE`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`), and the session has no channel flag | info, said once per project | nothing to fix: live CI events are not available there; `ci_status` still reads CI |
| the machine has managed Claude Code settings that do not set `channelsEnabled` | info, said once per project | nothing for you to install: an Owner switches channels on; said as probable, since settings sent from the admin console cannot be read here |
| the folder is not a git repository; origin is not on GitHub; there are no workflow files | info, said once per project | nothing to fix: what the plugin will not do here |

Where live CI events cannot arrive (the Bedrock, Vertex AI and Foundry rows), the launch line that tells you how to
relaunch with the channel flag, and the offer of `claude-gh`, are left out: neither would bring any. An API key is no
such case: Claude Code takes channels with a Claude Console API key as with a claude.ai login.

Some problems show only in GitHub's answers, so the channel notes them and **the next launch** reports them: a login
GitHub refuses (blocks), a certificate that does not verify, as on a network that inspects HTTPS (blocks; the fix is
`NODE_EXTRA_CA_CERTS`), a login with no `repo` scope, and an organisation whose single sign-on the login is not
authorised for. A good answer from GitHub takes the note off again.

**No nagging.**

- An `info` line, and the ones marked "said once per project", are said once in a project and never again.
- Say no to a fix and it is not offered again for 7 days. Its line is not shown either, unless it blocks.
- `RUNNERS_IO_NO_SETUP_CHECKS=1` turns every offer off. A problem that blocks still shows its one line.
- Nothing is said in `claude -p`, or after `/clear` or `/compact`: no check is even run.

**`/runners-io:doctor`** runs every check when you ask, with one live call to GitHub, and shows each as `ready` or
`NOT READY` with its fix. After a fix, Claude runs it again and confirms that the line now reads ready. It runs the
channel's `status` command, which you can run yourself:

```bash
node <the plugin's folder>/channel/dist/runners-io-channel.mjs status
```

On Windows the Node.js check relies on Claude Code running hook commands through Git Bash.

### Behind a company proxy

The channel reads `https_proxy` or `HTTPS_PROXY` (the lower-case one first) and `no_proxy` or `NO_PROXY`, the way `gh`
and curl do, on every Node.js it supports (20 or later). Node's own `fetch` ignores them, and only Node.js 24 and late
22 can be told otherwise, so the channel makes the request itself: a `CONNECT` to the proxy naming GitHub's host, then
the TLS handshake with GitHub inside that tunnel. With no proxy variable set, nothing changes: Node's own `fetch` is
used. And if you have told Node.js to read the proxy variables itself (`NODE_USE_ENV_PROXY=1`, on Node.js 24, or 22.21
and later), the channel stands aside and Node's own `fetch` does it.

- **What the proxy sees:** the host it is asked to connect to (`api.github.com:443`) and encrypted bytes. It is never
  handed your GitHub token or any header of the request, and GitHub's certificate is checked as always. On a network
  that inspects HTTPS, set `NODE_EXTRA_CA_CERTS` to your company's root certificate; the setup checks say so when a
  certificate does not verify.
- **A proxy's own login** (`http://user:password@proxy:8080`) is sent to the proxy in that `CONNECT` and nowhere else.
  It is never printed, logged or written to a file: the channel's log and the doctor name the proxy's host and port
  only.
- **`NO_PROXY`** lists hosts that are asked directly: a name matches itself and every name below it (`github.com`,
  `.github.com` and `*.github.com` all cover `api.github.com`), `host:port` matches that port only, and `*` is every
  host. An address range (`10.0.0.0/8`) is not read.
- **Not supported:** a SOCKS proxy, a proxy found through a PAC file, and a proxy that wants NTLM or Kerberos.
  `ALL_PROXY` is not read. **With a proxy set that the plugin cannot use, it makes no request at all**, to GitHub or to
  runners.io, rather than connect directly past a proxy you asked for; the setup checks and the doctor say so.
- If the proxy refuses or cannot be reached, the request is not sent some other way: the doctor's GitHub line reads
  `unknown` with the proxy's host and its answer (for example `HTTP 407`).

## Troubleshooting

- **Start with `/runners-io:doctor`.** It runs every [setup check](#setup-checks), shows what is not ready and offers
  the fix.
- **No events arrive.** Check that the session was started with the channel flag: if it was not, the plugin said so in
  a line at launch. Run `/mcp`: the `runners-io` server (the channel) should be connected. Run
  `node …/channel/dist/runners-io-channel.mjs status` in the repository to see the GitHub login, the repository, the
  branch and the pull request the channel would watch. Start with `claude --debug …` and read the channel's lines
  (`[runners-io-channel]`) in `~/.claude/debug/<session>.txt`.
- **The runners.io tools are gone after updating.** From 0.4.2 the plugin no longer installs the runners.io MCP server.
  If you are a runners.io customer, [add it back](configuration.md#for-runnersio-customers-the-mcp-server-optional). If you are not,
  nothing you used has changed.
- **Behind a company proxy.** The channel uses `HTTPS_PROXY` and `NO_PROXY` as `gh` does
  ([Behind a company proxy](#behind-a-company-proxy)). The doctor says which way requests go, and what the proxy
  answered when it refused.
- **A fork, and nothing is watched.** The channel looks for your branch's pull request on the repository you forked
  from, then in your fork. `status` prints the pull request it would watch and on which repository. A pull request
  whose head is another branch than the one you are on is not the branch's: name it to `subscribe`.
- **A colleague's branch, and nothing is watched.** Since 0.3.16 only pull requests your GitHub login opened are
  watched without being named. The channel says once which pull request it left alone; ask Claude to watch it and it
  calls `subscribe` with that `repo` and `pr`. `status` shows the login GitHub sees.
- **Claude Code on Bedrock, Vertex AI or Foundry.** Claude Code delivers no channel events there, so nothing is pushed
  whatever flag the session is started with. Ask Claude for a pull request's CI (`ci_status`), which works everywhere.
- **"the GitHub CLI (gh) is not installed / not signed in".** Ask Claude to use the `setup-github` skill.
- **"no repo scope", or "GitHub no longer shows PR #n".** A private repository needs a `gh` login with the `repo` scope:
  `gh auth refresh --hostname github.com --scopes repo`. An organisation that enforces SSO needs the token authorised
  for it. A PR link in a tool's output that GitHub has never shown (a test fixture or a plan naming a PR number that
  does not exist) is dropped without a word.
- **"blocked by org policy".** Your organisation has not turned channels on; see Team and Enterprise above.
- **The channel connects but never registers.** The channel answers on MCP protocol revision 2025-11-25 or earlier,
  because Claude Code does not register a channel that answers with revision 2026-07-28. If your Claude Code still does not register it, set
  `MCP_PROTOCOL_NEGOTIATION=legacy` in the environment you start Claude Code from.
