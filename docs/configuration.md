# Configuration

Choosing what a session watches, the plugin's options, the settings read from the environment, and the optional
runners.io MCP server.

## Choosing what to watch

**Automatically:** the pull request for the branch your session's folder is on, when your GitHub login opened it.
The channel reads the repository from `git remote get-url origin` and the branch from `git branch --show-current`, and
follows you when you switch branch.

**Only your own pull requests, unless you opt in** (since 0.3.16). Somebody else's pull request carries their text into
your session: their branch and commit names, and their logs when a failure is read. So when the branch you are on
belongs to a colleague's pull request (after `gh pr checkout 123`, say), the channel does not watch it: it says so
once (`channel_pr_not_yours`, with the pull request's number), and Claude watches it only when you ask, by naming it
to `subscribe` (`repo` and `pr`). A repository scope (below) covers only your own pull requests unless it is told
otherwise. While GitHub does not say which login is signed in, nothing is taken for yours, and the channel looks again
shortly.

**In a fork**, that pull request usually lives on the repository you forked from, with your fork's branch as its head
(`you:fix-login` on `acme/widgets`), so the channel looks there first and in your fork after it. It knows the
repository you forked from by your clone's `upstream` remote, when that is a GitHub repository; without one it asks
GitHub once which repository yours was forked from. A failure on it is reported with "comes from a fork": Claude tells
you and reads the log when you ask, as for any fork's pull request.

The automatic watch, and the hook's watch of a pull request just opened (below), send every kind except
`ci.workflow_succeeded`, `ci.workflow_started` and `ci.job_stuck_queued`:
`ci.run_all_done` says when all CI has finished, which workflows did not succeed and whether the pull request may be
ready to merge. `subscribe` with `events` naming them still gets them.

### The plugin's options

Three options, in `/config` (or `/plugin`, runners-io, configure), saved by Claude Code in your own `settings.json`:

| option | default | what it does |
|---|---|---|
| `auto_subscribe` | `pr` | `pr`: watch the current branch's pull request without being asked. `off`: only what Claude subscribes to, and the hook hands nothing over either |
| `review_requests` | `off` | `on`: hear `review.requested` when somebody asks your GitHub login, or one of its teams, to review a pull request (below) |
| `telemetry` | `on` | `off`: the plugin sends runners.io nothing ([Telemetry](telemetry.md#telemetry)) |

### Review requests (off by default)

With `review_requests` set to `on`, the session hears `review.requested` when somebody asks your GitHub login, or one
of its teams, to review a pull request, including one the session is not watching. Meta: `repo`, `pr`, `requester`,
`requester_type` (`bot` or `user`), `reviewer` (your login, or `org/team`) and `url`; never the title. It is one
GraphQL search (`is:pr is:open review-requested:@me`, the 30 most recently updated) every 3 minutes, 1 point of
GraphQL's own budget, shared by every session on the machine. Each request is sent once, and a request made before the
session first looked is never sent. Every session with the option on hears every request, which is why it is off by
default.

### The tools

| tool | what it does |
|---|---|
| `subscribe` | watch a pull request (`repo` and `pr`; by default the current branch's, when your login opened it), optionally only some `events`. It answers the PR's state now; after that only changes are pushed. With `scope: "repo"`, watch a whole repository (below) |
| `unsubscribe` | stop watching one pull request (with no arguments, the current branch's), every one in a repository (`whole_repo: true`), or everything (`all: true`). With `scope: "repo"`, end a repository's scope |
| `list_subscriptions` | what this session watches: the scopes set for the project, what each holds and leaves out, the pull requests, and the mutes |
| `ci_status` | a pull request's state now, without subscribing |
| `mute` | stop hearing, in this session only, a pull request (`repo` and `pr`), some `kinds` on every pull request, kinds on one pull request, or one `workflow` by name. At most 50 |
| `unmute` | remove a mute (the same fields it was made with), or every one (`all: true`) |

Subscriptions and mutes live in the channel's process, so each session has its own and they end with the session;
nothing is written to disk but a repository scope (below). A merged or closed pull request ends its own subscription.
Unsubscribing the current branch's pull request mutes it until the branch changes, so the automatic watch does not
add it back. Claude Code asks before the first `subscribe` call like any tool; to allow the channel's tools without
asking, add this to your settings:

```json
{ "permissions": { "allow": ["mcp__plugin_runners-io_runners-io__*"] } }
```

### A whole repository (a scope)

`subscribe` with `scope: "repo"` watches the open pull requests your GitHub login opened in a repository (`repo`, by
default the session's own), ones opened later included, with no further `subscribe` call; `involves` (below) widens it
to other people's, when you ask.

- **Kept for the project.** A scope is the one choice written to disk: one file per project, `0600` in a `0700` folder,
  in `scopes/<hash of the project folder>.json` ([What it writes](data-flows.md#what-it-writes)). It holds repository names and the
  choices made: nothing GitHub sent, and no token. A restarted session goes on watching, and every session of the
  project shares it. A file that is a symlink, belongs to another user or cannot be read is never used or replaced.
- **`involves`.** `mine` (the default since 0.3.16) is the open pull requests your GitHub login opened. The other two
  cover other people's pull requests, so they are used only when asked for by name: `me` is those your login opened,
  is assigned to or is asked to review, and `all` is every open pull request.
- **A scope saved before 0.3.16.** Until then a scope set without `involves` was saved as `all`, and the file did not
  say whether `all` was chosen. So the first session of 0.3.16 or later reads a saved `all` as `mine`, says so once
  (`channel_scope_narrowed`, naming the repository and how to widen it again), and rewrites the file in its new format.
- **What it costs.** One request a minute for the repository's list of open pull requests, free while the list is
  unchanged and shared between sessions; the newest 100 open pull requests are read. Each pull request the scope
  holds is then a watch like any other: about 24 GitHub requests an hour while it is quiet, more while its CI runs,
  and about 60 GraphQL points an hour for the review kinds.
- **The cap.** A scope's pull requests count towards the 20 a session watches. A scope takes only the places nothing
  else has, the newest open pull requests first, and when more are open than fit, the channel says so once
  (`channel_scope_capped`) and `list_subscriptions` shows it. At the cap, a `subscribe` by name takes the place of the
  scope's oldest.
- **Unsubscribing under a scope.** Unsubscribing one pull request of a scoped repository mutes it in this session, so
  the scope does not add it back. `unsubscribe` with `scope: "repo"` ends the scope, for the project. `whole_repo: true`
  and `all: true` end the scopes they cover as well, and say so.

Only a repository can be a scope: an organisation or a whole account is refused.

### The hook after a Bash call

**After every Bash call, and after a `create_pull_request` tool of an MCP server, a hook of the plugin's runs.** It is
given the call's output by Claude Code, reads it for one thing, links to pull requests on github.com, and sends
nothing anywhere: it makes no network request. When the output names a pull request in the repository your session's
folder belongs to (or, in a fork, the repository it was forked from), it leaves a small file for the channel
([What it writes](data-flows.md#what-it-writes)), which watches that pull request only if GitHub says your login opened it,
minutes ago. Everything else in the output is ignored and nothing of it is kept.

A pull request URL in a log, a README or a comment is text anyone can write, so nothing else is watched this way. The
hook hands over at most 5 pull requests from one call, and a session watches at most 20 in all. **When Claude opens a pull request in this repository and it is
not handed over** (the channel is off, `auto_subscribe` is `off`, or the hand-over failed), the hook asks Claude to
subscribe, and Claude chooses. **A pull request in another repository** is neither watched nor prompted for by the
hook: Claude subscribes to it only when asked.

## Settings in the environment

These are read from the environment you start Claude Code from. None is needed.

| variable | default | what it does |
|---|---|---|
| `RUNNERS_IO_NO_CLAUDE_GH_OFFER` | unset | `1`: Claude never offers to set up `claude-gh` at the start of a session |
| `RUNNERS_IO_NO_SETUP_CHECKS` | unset | `1`: Claude never offers a fix from the [setup checks](troubleshooting.md#setup-checks); a problem that blocks the plugin still shows its one line at launch |
| `RUNNERS_IO_POLL_SECONDS` | `20` | seconds between looks at a pull request whose CI is running, 5 to 300; the slower looks are never shorter than this |
| `RUNNERS_IO_RATE_FLOOR` | `200` | below this many GitHub requests left in the hour, look four times less often (on top of the backoff at 30% and 15% left). Raise it when the same `gh` login also drives other tools |
| `RUNNERS_IO_EVENT_LOG_DIR` | off | an absolute directory for [the event log](event-log.md) |
| `RUNNERS_IO_TELEMETRY` | on | `off`: the plugin sends runners.io nothing: no install ping and no report of its own faults ([Telemetry](telemetry.md#telemetry)). `DO_NOT_TRACK=1` does the same, and so does the plugin's `telemetry` option |
| `RUNNERS_IO_GITHUB_API` | `https://api.github.com` | a GitHub Enterprise Server's https API address ([Security](security.md#security)) |
| `https_proxy`, `HTTPS_PROXY` | unset | the `http://` or `https://` proxy the channel reaches GitHub through ([Behind a company proxy](troubleshooting.md#behind-a-company-proxy)); the lower-case name is read first |
| `no_proxy`, `NO_PROXY` | unset | hosts asked directly, past the proxy |

## For runners.io customers: the MCP server (optional)

**The plugin does not install it, and nothing above needs it.** runners.io has an MCP server of its own, at
`https://mcp.runners.io/mcp`, with tools that read a runners.io organisation's jobs, logs, test results, cache and
spend. It is for runners.io customers and it is a separate thing from this plugin.

If you want it, run `/runners-io:sign-in`. Claude asks first, and only with your yes runs:

```bash
claude mcp add --transport http --scope user runnersio https://mcp.runners.io/mcp
```

That adds one entry, `runnersio`, to your own Claude Code configuration. From then on Claude Code connects to
`https://mcp.runners.io/mcp` at the start of every session; until you sign in, that connection carries no token and
nothing from your session. You sign in with `/mcp`, on runners.io, and approve read access. Two of its tools can change
your account, `cancel_job` and `delete_cache_entry`: they do nothing unless you approved the connection for write
access, your organisation has switched write tools on, and the call passes `confirm: true`. To take it out again:
`claude mcp remove runnersio --scope user`.

**Updating from 0.4.1 or earlier?** Those versions installed this server for everybody, as `runners-io-mcp`, and
every session connected to it. From 0.4.2 that entry is gone. If you used its tools, run `/runners-io:sign-in` and sign
in once more.
