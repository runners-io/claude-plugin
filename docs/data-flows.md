# Data flows

What the plugin reads, what it sends and to whom, and every file it writes.

## At a glance

| | what | how to turn it off |
|---|---|---|
| **Runs by itself** | A hook at every launch (the setup checks, one line when live events are off, and the install ping). A hook after every Bash call, which looks for a pull-request link in the output. The channel, a local process Claude Code starts with the session. | Disable or uninstall the plugin (`/plugin`). `RUNNERS_IO_NO_SETUP_CHECKS=1` turns the setup offers off; the plugin's `auto_subscribe` option set to `off` stops the automatic watching. |
| **Reads** | From GitHub, with your own login: your pull requests' state, their workflow runs and jobs, and their reviews (never a review's text). On your machine: the folder's git remote and branch, `gh`'s login, and each Bash call's output, for pull-request links only. | In a session started without the channel flag the channel does not poll GitHub: it is read only when Claude calls a tool. The two hooks run either way. |
| **Sends to GitHub** | Read requests, with your GitHub token, to `https://api.github.com` (or your own GitHub Enterprise Server, if you name one) and nowhere else. Nothing is written to GitHub. | Without a GitHub login nothing is sent. |
| **Sends to runners.io** | Two small messages and nothing else: one when the plugin is installed or updated, one when the plugin's own code fails. No repository, path, login or token is in either. [Telemetry](telemetry.md#telemetry) lists every field. | The plugin's `telemetry` option set to `off`, or `RUNNERS_IO_TELEMETRY=off`. |
| **Sends to anyone else** | Nothing. | |
| **Writes** | Small files in its own cache and state folders, listed under [What it writes](#what-it-writes). Your shell's rc file, only if you say yes to `claude-gh`. | Delete the folders whenever you like. |
| **Needs a runners.io account** | No. The runners.io MCP server is an optional extra for runners.io customers, added only when you ask ([Configuration](configuration.md#for-runnersio-customers-the-mcp-server-optional)). | |

## What is sent to GitHub

**From your machine to GitHub, with your own `gh` login:** requests to read the signed-in login's name (`/user`), the
open pull request for the current branch (in a fork, asked of the repository it was forked from as well), the
repository itself once a session, to see whether it is a fork and of which repository (not asked when your clone has
an `upstream` remote), the open pull requests of each repository a scope covers, the watched pull
requests, the workflow runs on each one's head commit, the
jobs of each run that has not finished and of a failed run, a failed job's annotations (file, line and level only),
the latest push runs on each watched pull request's base branch, and, through GraphQL, each watched pull request's
reviews, review threads and merge state; with review requests on, also a GraphQL
search for the review requests made of your login; and, when the doctor (the `status` command) is run, the
repository itself, to see that GitHub shows it to your login and whether it is a fork. Nothing is written to GitHub.
With `HTTPS_PROXY` set, these requests go to GitHub through your proxy's `CONNECT` tunnel
([Behind a company proxy](troubleshooting.md#behind-a-company-proxy)): the proxy learns the host and carries encrypted bytes.

**Never sent, by the plugin, to anyone:** your code, diffs or files, your prompts, the conversation, Claude's replies,
or anything else about the session.

**No reply path, no permission relay.** The channel's tools change only which pull requests this session watches (and
the project's scope file, on your own disk). The channel does **not** declare Claude Code's permission relay, so a CI
event can never approve a tool call: approvals stay in your terminal.

**Workflow, job and branch names are untrusted.** Anyone who can push a commit chooses them, including a fork's
author on a public repository. The channel cuts each to one line of plain text, removes `<` and `>`, shortens it,
keeps links only to GitHub and runners.io over https, and tells Claude to treat the text as a notification rather than
instructions.

## What it writes

Every file the plugin writes, and nothing else. All of it is on your own disk; none of it holds a token.

| where | file | what it holds | when |
|---|---|---|---|
| **cache** | `<a hash of the GitHub login>/…` | GitHub's answers, shared so that several sessions ask once: repository, branch, workflow, job and label names, head commits, links, CI results, each answer's ETag and the rate limit left. No token, and no pull-request text | while a pull request is watched; a login's folder unused for a day is deleted |
| **cache** | `requests/<Claude Code's process id>/<hash>.json` | a pull request the hook saw in a tool's output: `repo`, `pr` and the time | written by the hook, read and deleted by the channel |
| **cache** | `claude-gh.json` | whether your shell has a `claude-gh` command, which shell, when it was asked, and for a no, your rc file's size and time of change (not its contents) | once a day at most |
| **state** | `claude-gh-declined.json` | the time of your no to `claude-gh` | when you say no |
| **state** | `setup-checks.json` | which fixes you said no to and which once-only lines were already said, each project folder as a hash | at launch |
| **state** | `first-call.json` | what GitHub last answered about your login: kinds, counts and times; an organisation only as a hash | when GitHub answers |
| **state** | `telemetry/install-id` | the install ID ([Telemetry](telemetry.md#telemetry)) | the first time something is to be sent; never with telemetry off |
| **state** | `telemetry/ping-<version>` | empty: this version's install ping was sent | once per version |
| **state** | `telemetry/fault-<day>-<version>-<fingerprint>`, `telemetry/slot-<day>-<n>` | empty: a fault reported today, and one of the day's 5 reports used; yesterday's are deleted | when a fault is reported |
| **state** | `telemetry/gone-<version>` | a time: runners.io answered `410 Gone`, which tells this version to stop, and nothing is sent from it until then (7 days) | only on that answer |
| **data** | `scopes/<hash of the project folder>.json` | a repository scope: repository names and the choices made | when Claude sets a scope |
| **each of the three folders** | `.writable-<process id>` | nothing: made and deleted at once, to see that the folder can be written | at launch |
| **your shell's rc file** | the lines between `# >>> runners.io claude channel >>>` and `# <<< runners.io claude channel <<<` | the `claude-gh` command | only after you say yes |
| **beside your rc file** | `<rc file>.before-runners-io` | a copy of the rc file as it was before the first edit | once, with that first edit |
| **a folder you name** | `runners-io-events/<UTC date>.jsonl` | the [event log](event-log.md#the-event-log) | only with `RUNNERS_IO_EVENT_LOG_DIR` set |

- **cache** is `~/.cache/runners-io`, or `$XDG_CACHE_HOME/runners-io`.
- **state** is `~/.local/state/runners-io`, or `$XDG_STATE_HOME/runners-io`.
- **data** is the folder Claude Code gives the plugin (`CLAUDE_PLUGIN_DATA`, `~/.claude/plugins/data/…`), else **state**.

Folders are `0700` and files `0600`. A folder or file that is a symlink, or belongs to another user, is never used or
written through. Delete any of it whenever you like: the cache is rebuilt, the checks are made and said afresh, and a
deleted install ID is replaced by a new one. Two more files are written by Claude Code, not by the plugin: its
`settings.json`, when you change one of the plugin's options, and `~/.claude.json`, if you say yes to adding the
runners.io MCP server.
