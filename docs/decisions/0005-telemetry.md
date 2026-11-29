# 0005. Two telemetry messages, on by default, with a switch

## Context

The plugin runs on machines its authors never see. Without any signal, a release that breaks at launch for one
platform looks the same as a release nobody installed. With too much signal, a tool that reads private repositories
becomes a tool that reports on them.

## Decision

The plugin sends runners.io two kinds of message and nothing else:

1. an install ping, once after an install and once more when the version changes;
2. a report when the plugin's own code fails: an exception nothing caught, or one of its own consistency checks.

A message is a fixed set of fields under 1 KB. Both kinds hold a random ID made on the machine, the version, the
operating system and Node's major version. A ping adds the version it replaced. A report adds the part that failed,
the error's class name, a fingerprint, up to eight stack frames naming only the plugin's own files, and the check's
code when a check failed. A message is built from that list. Nothing reads a repository, a path, a login, a token,
an error's message or the environment in order to send it, so there is nothing to strip.

Only the plugin's own faults are reported. GitHub answering with an error, the network, a proxy, a certificate, the
file system and a wrong setting are the machine's, and are never sent.

Telemetry is on by default, with no notice at first launch. The README lists every field. It is turned off by the
plugin's own `telemetry` setting, by `RUNNERS_IO_TELEMETRY=off`, by `DO_NOT_TRACK=1`, or by Claude Code's own
switches.

## Consequences

- The address is a constant in the source and cannot be repointed by the environment.
- Each message is claimed by creating a file that can be created only once, so two sessions cannot both send it. A
  fault is sent once per version per day, and one install sends at most five reports a day.
- A send has a two-second limit and is never retried. Where the state folder cannot be written, nothing is sent.
- The endpoint can tell a version to stop: after a 410 answer that version sends nothing for seven days.
