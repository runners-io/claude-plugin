# Telemetry

Everything the plugin sends to runners.io: both messages, every field, what is never sent, and how to turn it off.

## Telemetry

**On by default. One setting turns it off.** This page is the whole of it. The code is
[`lib/telemetry/`](../lib/telemetry/), and [`channel/test/unit/telemetry.test.mjs`](../channel/test/unit/telemetry.test.mjs)
holds it to what is said here.

From version 0.4.0 the plugin sends runners.io two kinds of message, and nothing else.

| | |
|---|---|
| **Where** | `https://www.runners.io/api/plugin/telemetry`, and no other address. It is a constant in the code and nothing in the environment can repoint it. A redirect is never followed |
| **How** | One HTTPS `POST` of JSON. No cookie, and no header of the plugin's but `content-type: application/json` (Node.js adds its own standard ones, such as `user-agent: node`) |
| **Size** | Under 1 KB, always: a larger message is not sent |
| **Time limit** | 2 seconds. It never slows or breaks the session |
| **Retried** | Never. A message that does not arrive is dropped |

### 1. An install ping

Sent **once after the plugin is installed and once more when its version changes**, by the launch hook, at a launch
with a person at it. Never in a headless run (`claude -p`), and never again for that version, whether or not it
arrived. This is all of it:

```json
{
  "kind": "update",
  "install_id": "3f2a9c1e-0b7d-4c55-9a51-6c8e2f0d4b11",
  "version": "0.5.0",
  "previous_version": "0.4.1",
  "os": "darwin",
  "node_major": 22
}
```

| field | what it is |
|---|---|
| `kind` | `install` or `update` |
| `install_id` | the install ID (below) |
| `version` | the plugin's version |
| `previous_version` | the version it replaced, when there was one |
| `os` | Node.js's name for your operating system, for example `darwin` |
| `node_major` | the major version of Node.js the plugin runs on |

### 2. A report when the plugin's own code fails

Sent when an exception nothing caught ends the channel or a hook, when one of the plugin's tools throws instead of
answering, or when one of the plugin's own consistency checks fails. At most one report per fault per version per day,
and **at most 5 a day** from one install, whatever fails. This is all of it:

```json
{
  "kind": "error",
  "install_id": "3f2a9c1e-0b7d-4c55-9a51-6c8e2f0d4b11",
  "version": "0.5.0",
  "os": "darwin",
  "node_major": 22,
  "component": "channel",
  "error_name": "TypeError",
  "fingerprint": "5a3570c338930a6c",
  "frames": [
    "holdScope runners-io-channel.mjs:2213:19",
    "Poller.tick runners-io-channel.mjs:3050:7",
    "<external>"
  ]
}
```

| field | what it is |
|---|---|
| `kind` | `error` |
| `install_id`, `version`, `os`, `node_major` | as in the ping |
| `component` | which part of the plugin failed: `channel`, `hook:session-start`, `tool:ci_status` |
| `error_name` | the kind of error, for example `TypeError`. Never its message |
| `fingerprint` | 16 characters that identify the fault, worked out from the error's name and the plugin's own top frames |
| `frames` | up to 8 lines naming a function and a line in the plugin's own files, such as `holdScope runners-io-channel.mjs:2213:19`: the file's base name, never a path. A line outside the plugin's files is written `<external>` |
| `code` | a short code, only when one of the plugin's own checks failed, for example `watch_cap_exceeded` |

### What is never sent

It never sends the error's message, a file path, your username, your machine's name, the folder you are working in,
the name or number of any repository, branch or pull request, a GitHub login, a token, an environment variable, or
anything from the [event log](event-log.md#the-event-log). Nothing in the code reads any of those to build a message.

A failure that is not the plugin's own is not reported at all: GitHub refusing a request, a network or proxy error, a
problem with git, with the GitHub CLI or with files on your machine. So is a failure whose stack never passes through
the plugin's own files. There is no Sentry key, or any other key, in the plugin.

### The install ID, honestly

The install ID is a random UUID. The plugin makes it on your machine the first time it has something to send, and
keeps it in `telemetry/install-id` in its state folder ([What it writes](data-flows.md#what-it-writes)). It is not worked out from
anything about you, your machine, your GitHub account or a runners.io account, and the plugin sends nothing else that
could tie it to one.

Two things you should know about it all the same. **It stays the same** across launches and updates, so runners.io can
tell that two messages came from one install. And **it arrives with your IP address**, as every request to any web
site does. The [privacy policy](https://www.runners.io/privacy) is the promise about what runners.io does with both;
in short, in its own terms:

- **The messages are not kept.** runners.io keeps counts: installations and updates for each day, version and
  operating system, and faults for each day, version and fault code. For each distinct fault it also keeps the details
  its first report carried (the part of the plugin, the kind of error, the lines in the plugin's files, the operating
  system and the Node.js version).
- **Fault counts and fault details are deleted after 13 months.**
- **Each install ID is kept**, with the day it was first seen and its latest version, for as long as runners.io
  supports the plugin.
- **Your IP address is not stored with what the plugin sent.** It is used to limit how many messages are counted from
  one network in a day; for that, a code worked out from the first part of the address and that day's date is kept in
  its place, and deleted when the day is over.
- The first time a fault is seen in a version, its details, and no install ID, are also sent to Sentry, which
  runners.io uses to track errors.

To drop the ID, delete the `telemetry` folder. That also removes the note that this version's ping was sent, so if
telemetry is on, one more ping is sent at the next launch, with a new ID.

### Turning it off

Any one of these turns **both** messages off. The plugin then sends runners.io nothing and makes no install ID, and
everything else it does carries on unchanged.

**1. The plugin's own setting.** In Claude Code, open `/config` (or `/plugin`, choose runners-io, then configure) and
set **telemetry** to `off`. Claude Code saves it in your own `settings.json`; written by hand it is:

```json
{
  "pluginConfigs": {
    "runners-io@runners-io": { "options": { "telemetry": "off" } }
  }
}
```

**2. An environment variable**, in the shell you start Claude Code from:

```bash
export RUNNERS_IO_TELEMETRY=off   # or: export DO_NOT_TRACK=1
```

or in the `env` block of Claude Code's `settings.json`, which reaches the plugin too:

```json
{ "env": { "RUNNERS_IO_TELEMETRY": "off" } }
```

**3. Claude Code's own switches.** The plugin also stays silent when it finds `DISABLE_TELEMETRY` or
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` set in its environment.

| setting | turns it off when |
|---|---|
| the plugin's `telemetry` option | it is `off` |
| `RUNNERS_IO_TELEMETRY=off` | it is `off`, `0`, `false` or `no` |
| `DO_NOT_TRACK=1` | it is set to anything but nothing, `0`, `false`, `no` or `off` |
| `DISABLE_TELEMETRY` | the same |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | the same |

There is no notice at first launch, so this section and the manifest's description of the option are where it is
said. The channel reads the setting when it starts, so restart Claude Code after changing it.

### Checking it, and seeing a report

**Is it off?** Run `/runners-io:doctor`. One line reads `telemetry: on (…)`, or `telemetry: off (…)` with the setting
that turned it off, for example `telemetry: off (the plugin's telemetry setting is off (CLAUDE_PLUGIN_OPTION_TELEMETRY=off)): nothing is sent to runners.io`.
The doctor runs the channel's `status` command and hands it the plugin's setting. Run by hand, `status` sees your
shell's environment but not Claude Code's saved settings, so add the setting yourself to see the same answer:

```bash
node <the plugin's folder>/channel/dist/runners-io-channel.mjs status --telemetry-setting off
```

**What does a report look like on the wire?** This sends one report of a fault made on purpose, inside the same limits
as a real one, and says whether it was sent:

```bash
node <the plugin's folder>/channel/dist/runners-io-channel.mjs telemetry-test
```

**Behind a company proxy** (`HTTPS_PROXY`), the channel sends its messages through the proxy as it sends its GitHub
requests. A hook cannot, so there the channel sends the install ping and a hook's own fault is not reported.
