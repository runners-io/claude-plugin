# 0002. GitHub is read with the user's own `gh` login

## Context

The plugin needs to read pull requests, workflow runs, jobs and reviews, in private repositories too. It could ask
the user to sign in to a runners.io service that reads GitHub for them, or it could use a login the machine already
has.

A service in the middle would hold a credential for every user's repositories, would see every repository name and
would have to be running for the plugin to work. Most people who use Claude Code with GitHub already have the GitHub
CLI signed in.

## Decision

The channel reads GitHub directly from the user's machine. The token is `GH_TOKEN` or `GITHUB_TOKEN` when one is
set, else what `gh auth token` prints for the host being read. The plugin needs no runners.io account and installs no
runners.io server.

The token is handled as narrowly as it can be:

- `gh` is started by its absolute path from `PATH`, with no shell and fixed arguments. The working folder is a
  repository, and a file named `gh` in it must never be the program that is asked for the token.
- The token is kept in memory only, masked in the debug log, and never written to a file.
- A token is read only for the host it is sent to. Pointing the API setting at another host cannot carry a
  github.com token there.

## Consequences

- The plugin can see exactly what the user can see, and nothing else.
- A classic token needs the `repo` scope to read private repositories. The plugin only ever reads.
- A machine with no `gh` and no token gets a setup check that says so, not an error.
- Enterprise Server works by naming its API address. Its login comes from `gh` for that host.
