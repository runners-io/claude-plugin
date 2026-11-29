# Architecture

How the plugin is put together: what runs, what talks to what, and where anything is kept. The reasons behind the
main choices are in [decisions/](decisions/); what each release changed is in [../CHANGELOG.md](../CHANGELOG.md).

## The parts

```mermaid
flowchart LR
  subgraph machine["Your machine"]
    claude["Claude Code"]
    subgraph plugin["The plugin"]
      hooks["hooks/<br/>session-start, pr-created"]
      channel["channel<br/>(one bundled file)"]
      skills["skills/"]
      lib["lib/<br/>shared rules"]
    end
    gh["gh and git"]
    files[("state and cache folders")]
  end
  github["GitHub API"]
  runners["runners.io<br/>telemetry endpoint"]

  claude -- "starts at launch and after a tool call" --> hooks
  claude -- "starts as an MCP server (stdio)" --> channel
  channel -- "events and tool answers" --> claude
  claude -- "loads" --> skills
  hooks --> lib
  channel --> lib
  skills --> lib
  hooks -- "a pull request to watch" --> files
  files --> channel
  channel -- "reads the login" --> gh
  hooks -- "reads the folder's remote" --> gh
  channel -- "reads pull requests and CI, with your login" --> github
  channel -. "install ping, the plugin's own faults" .-> runners
  hooks -. "install ping, the plugin's own faults" .-> runners
```

Three things to read off the diagram:

- **GitHub is read from your machine, with your login.** Nothing about a repository, a pull request or a run passes
  through runners.io.
- **The dotted edge is the only one to runners.io.** It carries two small messages, described in
  [decisions/0005-telemetry.md](decisions/0005-telemetry.md), and a setting turns it off.
- **Everything the plugin's parts share is in `lib/`.** A hook is started, never imported. `lib/` imports nothing
  from the channel, the hooks or the skills, and a test reads the import graph to hold that.

## What runs, and when

| What | Started by | When | What it does |
|---|---|---|---|
| `hooks/session-start.mjs` | Claude Code (`SessionStart`) | every launch | Runs the setup checks, says what the machine is missing, sends the install ping once per version. |
| `hooks/pr-created.mjs` | Claude Code (`PostToolUse`) | after a Bash call or a `create_pull_request` tool | Reads the tool's output for pull-request links and hands them to the session's channel. Makes no network request. |
| `hooks/readiness.mjs` | a person, or the doctor skill | on demand | The setup checks from a command line: `check`, and `decline <id>`. |
| `hooks/node.sh` | both hooks' commands | before each hook | Starts the hook with Node.js, and says so when Node.js is missing or older than 20. |
| the channel | Claude Code, as an MCP server | for the whole session | Watches pull requests on GitHub and pushes what changes. Offers six read-only tools. |
| the skills | Claude Code | when Claude or the user asks | Instructions for Claude: fix a failing run, watch a pull request, sign in, set up GitHub, run the doctor. |

The hooks are plain JavaScript run as they are. The channel is TypeScript in `channel/src`, bundled into the one
committed file `channel/dist/runners-io-channel.mjs`. Neither installs anything when it runs.

## Modules

### `lib/`: shared by the hooks, the skills and the channel

| Module | Responsibility |
|---|---|
| `paths.mjs` | Where the plugin's state and cache folders are. |
| `private-fs.mjs` | A folder that is this user's own, and a file written whole or not at all. |
| `programs.mjs` | The absolute path of `gh`, `git` or `ps` from `PATH`, never the working folder. |
| `run.mjs` | The one place a program is started: no shell, fixed arguments, a time limit. |
| `github-names.mjs` | The names GitHub allows: a repository, a remote, a pull request's address, an id. |
| `proxy.mjs` | Which proxy the environment names for an address, and when no request may be made at all. |
| `launch.mjs` | How this session was started: with the channel's flag, without it, or headless. |
| `checks/` | The launch checks as an ordered table. Each check names the checks it needs, and is listed as skipped when one of them is not ready. One file per subject: programs, login, repository, environment, folders. |
| `readiness/` | What the checks share: a row and its ranks, the small JSON files, what GitHub last answered, what was said or declined, and how rows are shown. `setup.mjs` is one launch's whole path, for the SessionStart hook. |
| `telemetry/` | The two messages sent to runners.io. `policy.mjs` decides whether anything may be sent and where, `scrub.mjs` is the privacy boundary (what is never reported, and how a stack becomes a few frames of the plugin's own files), `report.mjs` builds a message from its fixed fields, and `sender.mjs` claims and sends it. |
| `errors.mjs` | `MachineError`: a failure that is the machine's or its settings', never reported as the plugin's. |
| `internal-codes.mjs` | The codes a failed consistency check may send. |
| `conclusions.mjs` | Which conclusions of a run or a job are failures. |
| `json.mjs` | Narrowing JSON that somebody else wrote. |

### `channel/src/`: the channel

| Module | Responsibility |
|---|---|
| `main.ts` | The entry point: the server, and the `status`, `version` and `telemetry-test` commands. |
| `mcp.ts` | The MCP stdio server: the channel capability, the tools, and nothing that could approve a tool call. |
| `instructions.ts` | What Claude is told about the channel's messages, once per session. |
| `config.ts` | The settings read from the environment, each checked before it is used. |
| `poller.ts`, `poller/loop.ts` | The loop: what is due, the order of a pass, the back-off near the rate limit, the sleep and the heartbeat. |
| `poller/snapshot.ts` | One look at a watched pull request: its state, and the changes since the last look. |
| `poller/outbox.ts` | The send path: whether an event is wanted, the mutes, the throttles and their held-back notices. |
| `watchers/` | What the loop watches beside a pull request's own runs: a repository scope, reviews, jobs, review requests and base branches. Each is `create(ctx)` returning `tick`, `forget` and `size`. |
| `read-snapshot.ts` | Reading one pull request's state from GitHub, for the poller and for the tools. |
| `cadence.ts` | How often each pull request is looked at, and how the pace slows near the rate limit. |
| `state.ts` | A pull request's snapshot, and the changes between two snapshots. |
| `subscriptions.ts` | What this session watches and what it has muted. |
| `scopes.ts` | A repository watched as a whole: the scope file and the list of its open pull requests. |
| `tools/` | The six tools: `subscribe`, `unsubscribe`, `list_subscriptions`, `ci_status`, `mute`, `unmute`. One module each, as a definition and a handler, put together in `tools/index.ts`. |
| `events/registry.ts` | One entry per kind of event: its group, whether the automatic watch leaves it out, whether the throttle lets it through, GitHub's time for it, and how it is written. The lists of kinds are derived from it. |
| `events/render-*.ts` | What each kind says, one module per group: CI, the pull request, reviews, the base branch. |
| `sanitize.ts` | The security boundary for text a repository chose: cleaning, safe links, and the fenced, quoted names. It knows no event kinds. |
| `format.ts` | An event as a message for Claude, from the registry: what happened, what to do, the reply asked for, a link and the names. |
| `github/client.ts` | The GitHub client as the rest of the channel uses it. |
| `github/auth.ts` | Reading the login: which token serves which host, and `gh` as the fallback. |
| `github/transport.ts` | One request and its answer: ETags, the shared store's lease, the rate limit and its waits, the refusals. |
| `github/pulls.ts` | The readings: a pull request, its runs and jobs, reviews, review requests, a repository's open pull requests. |
| `github/types.ts` | The shapes the client answers with, and the one result shape. |
| `shared.ts` | The store through which sessions on one machine share their GitHub reads. |
| `proxy.ts` | A request to GitHub through a company proxy: a CONNECT tunnel with TLS end to end. |
| `git.ts` | The session folder's repository, branch and pushed commits, read with `git`. |
| `jobs.ts`, `reviews.ts`, `requests.ts`, `forks.ts` | One kind of reading each: failed jobs, reviews, review requests, a fork's parent. |
| `rules.mjs` | Rules the channel shares with `scripts/event-log-summary.mjs`. |
| `hookrequests.ts` | The pull requests the hook handed over. |
| `firstcall.ts` | What GitHub answered on the first calls, kept for the next launch's setup checks. |
| `doctor.ts` | The rows the `status` command adds from one live GitHub call. |
| `eventlog.ts` | The optional local event log. |
| `faults.ts`, `log.ts` | Reporting a failed consistency check, and the debug log with tokens masked. |

### `scripts/` and `skills/`

| Path | Responsibility |
|---|---|
| `scripts/check-plugin.mjs` | The plugin's own promises: names, one version in every field, a bundle that reads GitHub and nothing else. |
| `scripts/event-log-summary.mjs`, `scripts/summary/` | Reads the local event log and reports what the channel sent, missed or was late with: reading, the analysis, the check against GitHub and the output, one module each. |
| `skills/*/SKILL.md` | The five skills' instructions. |
| `skills/setup-github/claude-gh.mjs` | Adds and removes the `claude-gh` shell function, and remembers a no. |

## How an event reaches Claude

1. **A pass starts.** `poller/loop.ts` wakes every poll interval (20 s by default) and picks the pull requests that are
   due (`cadence.ts`): every pass while CI runs, every minute while something is pending, every two to five minutes
   once everything has finished.
2. **GitHub is asked.** `github/transport.ts` sends each request with the last answer's ETag. An unchanged resource answers 304,
   which does not count against the hourly limit. Before asking, the session takes the path's lease in the shared
   store (`shared.ts`); another session that asked recently has already left the answer there.
3. **Two snapshots are compared.** `state.ts` turns the difference into changes: a workflow failed, the head moved, a
   conflict appeared, a review arrived, everything finished.
4. **The change becomes a message.** The kind's entry in `events/registry.ts` writes what happened, then one sentence saying what to do. Every name
   that came from the repository (a branch, a workflow, a label, a path, a login) is cleaned and placed after a
   fixed label that the instructions tell Claude to treat as data.
5. **Mutes and limits apply** in `poller/outbox.ts`. A muted kind is dropped. A pull request or a session that changes too often is held
   back, with one message saying so, except for the events that end a wait (all done, merged, closed, the first
   failure on a commit).
6. **The message is pushed.** `mcp.ts` writes one `notifications/claude/channel` notification to Claude Code.

A pull request Claude opens is picked up without a tool call: `hooks/pr-created.mjs` writes one small file under the
cache folder, named for the Claude process, and the channel of that process reads it (`hookrequests.ts`). Whether the
pull request is then watched is the channel's decision, from GitHub's own answers.

A session started without the channel's flag still has the tools: `ci_status` reads a pull request's state on demand.

## One result shape

Every function that asks GitHub answers an `ApiResult`, and never throws for an answer GitHub gave:

| kind | means |
|---|---|
| `ok` | The reading, as a value the channel has checked the shape of. |
| `auth` | There is no usable login. The value says why, and becomes a setup message. |
| `not_found` | GitHub has no such thing, or does not show it to this login. |
| `retry` | No answer this time: the reason, and how long GitHub said to wait when it said. |

A caller handles the four cases where it stands. Nothing above the client needs a `try` around a read, and a new
reading gets the same four cases without a new convention.

## Where state lives

| Where | What | Kept for |
|---|---|---|
| memory, in the channel | Subscriptions, mutes, the last snapshot of each pull request, the GitHub token. | the session |
| the cache folder: `$XDG_CACHE_HOME/runners-io`, else `~/.cache/runners-io` | The shared store of GitHub reads (one folder per login), the hook's requests, the remembered `claude-gh` answer. | a day or less; safe to delete |
| the state folder: `$XDG_STATE_HOME/runners-io`, else `~/.local/state/runners-io` | What GitHub last answered (`first-call.json`), what was said or declined (`setup-checks.json`, `claude-gh-declined.json`), the telemetry's claims (`telemetry/`). | until it expires |
| the scope folder: `CLAUDE_PLUGIN_DATA` when Claude Code gives one, else the state folder | One file per project with its repository scopes. | until the scope is removed |
| the event log folder, only when `RUNNERS_IO_EVENT_LOG_DIR` is set | One JSON-lines file per day of what the channel did. | 14 days |
| your shell's startup file, only if you accept the offer | The `claude-gh` block, between two marker lines, with a backup beside it. | until you remove it |

Every folder is checked to be a real folder of this user's own before anything is read from or written to it, every
file is 0600 in a 0700 folder, and nothing read back is trusted for its shape. The token is never written anywhere.
The README's "What it writes" section lists every file by name.

## What the plugin will not do

- **Write to GitHub.** Every request is a read. The tools change only what this process watches.
- **Approve a tool call.** The channel never declares the permission capability, so a CI event cannot answer a prompt.
- **Follow instructions from a repository.** Names chosen by whoever pushed are data, in the text and in the
  attributes.
- **Go around a proxy or a failed certificate check.** Where a request cannot be made the way the machine is set up
  to make it, no request is made, and the setup checks say why.
