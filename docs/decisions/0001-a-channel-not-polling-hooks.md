# 0001. Events reach Claude through a channel, not through hooks that poll

## Context

Claude should hear that CI failed on a pull request while the session is doing something else. Claude Code offers two
ways for a plugin to speak. A hook runs when the session does something (starts, calls a tool) and can add text to
that moment. A channel is an MCP server that stays up for the session and can push a message at any time. Channels
are a research preview, switched on by a flag when Claude Code is started.

A hook could poll GitHub each time a tool is called. It would say nothing while Claude waits, would run on every
tool call whether or not anything is watched, and would have nowhere to keep what it saw last.

## Decision

A channel does the watching: one process per session that polls GitHub at its own pace, keeps each pull request's
last state in memory and pushes only what changed. It is one-way. It declares the channel capability and its
read-only tools, and never the permission capability, so nothing it sends can approve a tool call.

Hooks do only what needs a session event: the setup checks at launch, and noticing a pull request's link in a tool's
output.

## Consequences

- Live events need the flag. Without it the tools still work, and `ci_status` reads a pull request on demand.
- The channel must be careful with GitHub's rate limit by itself: conditional requests, a pace per pull request, and a
  store shared between sessions ([0009](0009-sessions-share-their-github-reads.md)).
- The MCP server is written by hand and answers `initialize` with a protocol revision that can carry channel
  messages, whatever the client offers.
