# Decisions

Short records of the choices that shape the plugin, each with its context, the decision and what follows from it.
A record is added when a choice is made and is not edited afterwards, except to mark it as replaced by a later one.

| # | Decision |
|---|---|
| [0001](0001-a-channel-not-polling-hooks.md) | Events reach Claude through a channel, not through hooks that poll |
| [0002](0002-the-users-own-github-login.md) | GitHub is read with the user's own `gh` login |
| [0003](0003-the-bundle-is-committed.md) | The channel's bundle is committed |
| [0004](0004-no-runtime-dependencies.md) | No runtime dependencies |
| [0005](0005-telemetry.md) | Two telemetry messages, on by default, with a switch |
| [0006](0006-proxies-and-certificates.md) | Behind a proxy or a failed certificate check, fail closed |
| [0007](0007-consent-before-a-fix.md) | Claude offers to fix a failing run and waits for a yes |
| [0008](0008-hooks-are-plain-javascript.md) | The hooks and `lib/` are plain JavaScript |
| [0009](0009-sessions-share-their-github-reads.md) | Sessions on one machine share their GitHub reads |
