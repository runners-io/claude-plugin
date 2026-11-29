# Contributing

Thank you for looking. This page says how this repository works, which is a little unusual, and how to propose a
change so that it lands.

## This repository is a published copy

The plugin is developed in a private repository that holds more than the plugin. Each release is copied here by a
script, as one commit by `runners.io <noreply@runners.io>`, and tagged. So:

- `main` only ever holds released versions. It moves when a release is published and at no other time.
- Nothing is merged here through GitHub. A change made directly in this repository would be overwritten by the next
  release.
- Dependabot raises alerts here and opens no pull requests. Updates are made at the source.

[docs/releases.md](docs/releases.md) says what a release is.

## Proposing a change

Pull requests are welcome, as proposals. Open one against `main` and say what the change does and why.

When a proposal is accepted, a maintainer lands the same change in the source repository, with a `Co-authored-by`
line that credits you, and the next release carries it. Your pull request is closed once that release is out. It is
never merged here, for the reason above.

For anything larger than a fix, open an issue first. It is quicker to agree on the shape of a change before it is
written.

### The CI check on your pull request is red, and that is expected

This repository's CI runs on runners.io runners, and a pull request from a fork runs nothing on them. Every job's
first step refuses a fork's pull request before anything is checked out, so the check fails at once. It fails rather
than skips because a skipped check counts as a pass.

A red check on a fork's pull request therefore says nothing about your change. Run the checks on your own machine
(below) and say in the pull request that they pass. A maintainer runs them again when landing the change.

## Running the checks

You need Node.js 24 for the whole suite: the channel's tests are TypeScript, and are run as they are.

```bash
cd channel
npm ci --ignore-scripts
npm run check
```

`npm run check` is everything CI checks: the linter and the formatter (Biome), the typecheck, the build, the committed
bundle against that build, and the tests. `npm run format` rewrites files to the format.

The hooks and the bundle must also work on Node.js 20, the oldest version the plugin supports. With Node.js 20 active:

```bash
cd channel
npm run test:node20
```

Three things a change usually needs:

- **A rebuilt bundle.** `channel/dist/runners-io-channel.mjs` is committed and is what users run. After a change to
  `channel/src` or `lib/`, run `npm run build` and commit the result. `npm run verify-bundle` fails while the committed
  bundle and the rebuild differ.
- **A new version.** Every change raises the version, in every file that names one. `node scripts/check-plugin.mjs`
  says which.
- **A test.** The tests run against a fake GitHub (`channel/test/support/fake-github.mjs`) and never reach the network.

[docs/architecture.md](docs/architecture.md) shows how the parts fit together.

## Comments

The source is read by people deciding whether to trust the plugin with their GitHub login, so comments are held to
one policy.

- **Short, and in the present tense.** Say what the code does and why it does it that way.
- **Reasons, not history.** No account of the bug that led to a line, no dates, no figures from a past measurement,
  no "used to". What changed and when is in [CHANGELOG.md](CHANGELOG.md).
- **Keep** a one-line `/** */` on every export, units (ms, bytes), invariants, security reasons, and why the obvious
  way was not taken.
- **At most** three lines above a statement and about twelve for a file's header.
- **No** capitals for emphasis, and no issue or pull-request numbers.
- **Design reasoning goes in [docs/decisions/](docs/decisions/)**, as a short record with its context, the decision
  and its consequences. The source keeps the one-line reason and the record keeps the argument.

## Reporting a security issue

Please do not open a public issue or pull request for a vulnerability. Report it privately, through GitHub's
[private vulnerability reporting](https://github.com/runners-io/claude-plugin/security/advisories/new) or to
**security@runners.io**. [SECURITY.md](SECURITY.md) says what to include and what happens next.

## Conduct

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
