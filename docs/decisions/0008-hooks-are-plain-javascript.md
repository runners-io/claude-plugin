# 0008. The hooks and `lib/` are plain JavaScript

## Context

Claude Code starts a hook as a command. The hook must answer quickly, on whatever Node.js the user has from version
20 up, with nothing installed and nothing built. The channel is TypeScript, bundled ahead of time
([0003](0003-the-bundle-is-committed.md)), and it needs the same rules the hooks use: where the folders are, what a
repository's name may be, how a program is started, what may be sent.

## Decision

The hooks, and everything in `lib/` that the hooks, the skills and the channel share, are plain JavaScript modules
(`.mjs`) that Node.js runs as they are. The channel imports the same files, and its bundle carries a copy.

Types are kept without a build step:

- the small modules in `lib/` carry `// @ts-check` and JSDoc types, and are part of the typecheck;
- the larger ones have a declaration file (`.d.mts`) beside them.

Each hook is started through `hooks/node.sh`, a POSIX shell script. A machine with no Node.js, or an older one,
cannot run any of the plugin's JavaScript, so only a shell script can say so.

`hooks/` holds only what Claude Code or a person starts. A hook is never imported.

## Consequences

- One implementation of each rule serves the hook that runs at launch and the channel that runs all session.
- Code in `lib/` and `hooks/` may use only what Node.js 20 has, and their tests also run on Node.js 20.
- A hook that fails must not hold up the session: each one exits 0, and reports its own fault through the telemetry
  when that is on.
