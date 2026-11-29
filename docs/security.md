# Security

What the plugin trusts, what it never does, and what the development-channels flag means.

## Security

**Your GitHub token.** The channel asks `gh auth token` for it when it starts, and again every few minutes, or reads
`GH_TOKEN` / `GITHUB_TOKEN` if you set one. It keeps it in memory only. It sends it in one place: the
`Authorization` header of its requests to `https://api.github.com`. Behind a proxy (`HTTPS_PROXY`) that header is
written only inside TLS to GitHub, through the proxy's tunnel, so the proxy cannot read it; a redirect is never
followed, with or without a proxy, so the token is not carried to another address. With
`NODE_TLS_REJECT_UNAUTHORIZED=0` in the environment, which turns certificate checks off for everything Node.js does,
the plugin refuses to send the token at all. For GitHub Enterprise Server, set
`RUNNERS_IO_GITHUB_API` to your server's https API address, with no user name or password in it (one that has either
is refused): the channel then reads that server's own login
(`gh auth token --hostname <your server>`, with its port if the address has one, or `GH_ENTERPRISE_TOKEN` /
`GITHUB_ENTERPRISE_TOKEN` only when `GH_HOST` names that same server, since those two variables name no host of their own), never your github.com token, so a token
only ever goes to the host it belongs to, and a repository whose remote is on another host than that address is not
asked about. `RUNNERS_IO_TEST_FAKE_GITHUB=1` is for the plugin's own tests: it lets
`RUNNERS_IO_GITHUB_API` name a fake GitHub on this machine, which is then given `RUNNERS_IO_TEST_GITHUB_TOKEN` and
never your login. It never writes the token to disk, never puts it on a command line, and never prints or logs it:
every line of the event log and of the channel's own log goes through a redaction of GitHub token shapes and bearer
headers first, which `channel/test/unit/secrets.test.ts` and `channel/test/unit/eventlog.test.ts` check. The events sent to
Claude are built from named fields of GitHub's answers and never include it.

**Why the `repo` scope, when the plugin only reads.** The plugin makes read requests only: nothing in it writes to
GitHub. But a classic GitHub token has no read-only scope for private repositories:
`repo` is the one scope that lets `gh` see a private repository's pull requests and workflow runs at all, and it is
the scope `gh auth login` asks for by default. The plugin
uses whatever login `gh` already has, and asks for no scope of its own beyond that.

**What the development-channels flag allows.** The risk, plainly: Anthropic has not reviewed this channel, so the
flag lets code that no one but us has checked put text into your session; and it applies to every later update of
the plugin too, not only the version you read. To review each change before it runs, use a
[Pinned install](../README.md#install) (the one Install leads with) and move the pin yourself. During the research preview, Claude Code loads only allowlisted
channels unless it is started with `--dangerously-load-development-channels plugin:runners-io@<marketplace>`. That flag
lifts the allowlist **for this one entry** and nothing else: it does not turn off permission prompts, it does not
apply to any other plugin or server, and your organisation's `channelsEnabled` policy still applies. On Team and
Enterprise plans, an admin can instead approve this plugin in `allowedChannelPlugins`. Read this repository's code
before you choose either.

**What the plugin runs on your machine.** `gh auth token`, `git` (to read the folder's remote, branch and commits),
`ps` (to see whether the session was started with the channel flag; not on Windows), `node`, `sh` (a small wrapper, `hooks/node.sh`,
that starts each hook and says so when Node.js is missing), and, at the start of a session (not
again for a day once it has an answer), your own shell as a login shell to ask whether `claude-gh` exists
(`$SHELL -lic 'command -v claude-gh'`; fish: `type -q claude-gh`). bash is asked a second time, as `bash -ic`, when
the first answer is no, because a login bash reads `.bashrc` only when told to. Each start is stopped after 4 seconds,
and the shell's own process group is stopped with it, so what it started in the background stops too; a program that
left that group (a daemon such as `ssh-agent` or a `tmux` server) is left running, as it would be after you closed a
terminal. `gh`, `git` and `ps` are started by their full path, found on your `PATH` with relative and empty entries
left out, and never from the project folder, so a program of the same name planted in a repository is not run. Each
is started with a fixed list of
arguments, never through a shell with text from GitHub, and nothing from an event is ever run or evaluated. The
setup-github skill edits your shell's rc file only after asking you, and shows the lines first. The setup checks at
launch run `gh auth token` (to see that gh has a login; the token is not kept) and `git` in the session's folder,
read the account names in gh's own `hosts.yml`, read whether an organisation's managed Claude Code settings file on
the machine sets `channelsEnabled` (that one key, nothing else of the file), and write a file into each of the
plugin's own folders to see that they can. They make no network call.

**Reporting a vulnerability.** See [SECURITY.md](../SECURITY.md).
