# The channel's tests

`npm test` in `channel/` runs every test file under this folder with Node's own test runner. Nothing here talks to
GitHub or to runners.io: the tests start a fake GitHub, a fake proxy and a fake telemetry endpoint on `127.0.0.1`
(all in [`support/`](support/)), and the plugin is pointed at those.

## The folders

A test file lives in the folder of what it tests. A file that mixes two kinds stays whole, in the folder of its main
subject.

| folder | what goes in it |
|---|---|
| [`support/`](support/) | The fakes and helpers, which are not tests: `fake-github.mjs`, `fake-proxy.mjs`, `fake-endpoint.mjs`, `fake-machine.mjs` (a machine with nothing installed, for the hooks), `faulty.mjs` (faults made on purpose), `isolated-home.mjs`, and `pinned/`, the snapshots the pinned tests compare with. One test sits beside the fakes it holds: `fake-servers-close.test.mjs`. |
| [`unit/`](unit/) | One file per source module of `channel/src` and `lib/`, named for it: `config.test.ts` for `src/config.ts`. The module is called directly. A few start a fake server because the module is a client (`github`, `proxy`, `shared`, `forks`, `telemetry`). |
| [`behaviour/`](behaviour/) | The poller and the tools as a session meets them, driven through the fake GitHub: what is sent, when, and what a tool answers. `pinned.test.mjs` holds every message and tool definition to `support/pinned/`. |
| [`hooks/`](hooks/) | The hooks (`hooks/`), the setup checks they and `status` share (`lib/checks/`, `lib/readiness/`, `src/doctor.ts`), and the skills' scripts and wording. |
| [`bundle/`](bundle/) | What starts the built bundle, `dist/runners-io-channel.mjs`, as Claude Code does, and talks to it end to end. Run `npm run build` first: these read the bundle, not the source. |
| [`repo/`](repo/) | The repository's own promises: what the README discloses, the manifest check, which module may import which, how a split module's names are exported, the CI workflow. |
| [`scripts/`](scripts/) | The tests of `scripts/`: the event-log summary. |

A new test file starts with `import "../support/isolated-home.mjs";`, before any other import. It points the home,
state and cache folders at a new, empty folder, so nothing a test runs can read or write the real ones.

## Running them

From `channel/`, with Node.js 24 (the TypeScript tests are run as they are):

```bash
npm test                                          # everything
node --test "test/unit/**/*.test.*"               # one folder
node --test test/unit/config.test.ts              # one file
node --test --test-name-pattern "rateFloor" test/unit/config.test.ts
UPDATE_PINNED=1 node --test test/behaviour/pinned.test.mjs test/hooks/readiness-pinned.test.mjs   # rewrite the snapshots
```

`npm run test:node20` runs the nine files that are plain JavaScript and hold what a user's own Node.js runs, on the
oldest version the plugin supports: the four in `bundle/`, the hooks' `readiness`, `node-wrapper`, `session-start` and
`telemetry-hook`, and `unit/telemetry.test.mjs`. The hooks and the bundle are run by whatever Node.js the user has;
Node 20 has no proxy support of its own, so there the channel's is all there is; and the telemetry's limits and its
"never sent" cases must hold there too. Node 20 cannot run the TypeScript tests, and its runner takes no glob, so the
script lists the files.

## The token-shaped strings are made up

Many files here hold strings shaped like GitHub tokens, such as `gho_fakeToken123`, `ghp_…` and `github_pat_…`. **None
is, or ever was, a real token.** They exist because:

- the fake GitHub accepts one made-up token and refuses every other, so the tests can show what the channel does with
  a login that is refused;
- the redaction tests (`unit/secrets.test.ts`, `unit/log.test.ts`, `unit/eventlog.test.ts`) need token shapes to prove
  that a token never reaches a log line, an event or a file.

A secret scanner will flag them. `.gitleaks.toml` at the root of the repository lists this folder for that reason. If
you find a string here that you believe is a real credential, please report it as [SECURITY.md](../../SECURITY.md)
says.

## Which test holds which module

One row per source module. A module with no test file of its own names the tests that cover it through its callers.

### `channel/src`

| module | tests |
|---|---|
| `cadence.ts` | `unit/cadence.test.ts`; in the poller: `behaviour/cadence-poller.test.ts` |
| `config.ts` | `unit/config.test.ts`, `unit/secrets.test.ts` |
| `doctor.ts` | `hooks/doctor-rows.test.ts`; end to end: `bundle/doctor.test.mjs` |
| `eventlog.ts` | `unit/eventlog.test.ts` |
| `faults.ts` | `behaviour/faults.test.ts` |
| `firstcall.ts` | `unit/firstcall.test.ts` |
| `forks.ts` | `unit/forks.test.ts` |
| `format.ts` | `unit/format.test.ts`, `behaviour/pinned.test.mjs` |
| `git.ts` | `unit/git.test.ts`, `unit/programs.test.mjs` |
| `hookrequests.ts` | `unit/hookrequests.test.ts` |
| `instructions.ts` | `unit/instructions.test.ts`, `behaviour/actions.test.ts` |
| `jobs.ts` | `unit/jobs.test.ts` |
| `log.ts` | `unit/log.test.ts`, `unit/secrets.test.ts` |
| `main.ts` | `unit/main.test.ts`; `status` and the server: `bundle/doctor.test.mjs`, `bundle/bundle.test.mjs` |
| `mcp.ts` | `unit/mcp.test.ts`, `behaviour/faults.test.ts` |
| `poller.ts` | `behaviour/poller.test.ts`, `repo/poller-modules.test.ts` |
| `proxy.ts` | `unit/proxy.test.ts`; end to end: `bundle/proxy-bundle.test.mjs` |
| `read-snapshot.ts` | `unit/github.test.ts` |
| `requests.ts` | `unit/requests.test.ts` |
| `reviews.ts` | `unit/reviews.test.ts` |
| `rules.mjs` | `unit/rules.test.mjs`, `unit/cadence.test.ts` |
| `sanitize.ts` | `unit/sanitize.test.ts`, `unit/format.test.ts` |
| `scopes.ts` | `unit/scopes.test.ts` |
| `shared.ts` | `unit/shared.test.ts`, `behaviour/multi-session.test.ts` |
| `state.ts` | `unit/state.test.ts` |
| `subscriptions.ts` | `unit/subscriptions.test.ts`; through the tools: `behaviour/mute.test.ts`, `behaviour/caps.test.ts` |

### `channel/src/events`

| module | tests |
|---|---|
| `registry.ts` | `unit/events-registry.test.ts` |
| `meta.ts` | `behaviour/pinned.test.mjs` |
| `github-time.ts` | `unit/events-registry.test.ts`, `behaviour/pinned.test.mjs` |
| `parts.ts` | `unit/format.test.ts`, `behaviour/actions.test.ts` |
| `render-base.ts` | `unit/format.test.ts`, `behaviour/poller.test.ts` |
| `render-ci.ts` | `unit/format.test.ts`, `unit/jobs.test.ts` |
| `render-pr.ts` | `unit/format.test.ts`, `unit/state.test.ts` |
| `render-review.ts` | `unit/reviews.test.ts`, `unit/requests.test.ts` |
| `types.ts` | types only: `npm run typecheck` |

### `channel/src/github`

| module | tests |
|---|---|
| `auth.ts` | `unit/github.test.ts`, `unit/programs.test.mjs`, `repo/github-modules.test.ts` |
| `client.ts` | `unit/github.test.ts`, `repo/github-modules.test.ts` |
| `pulls.ts` | `repo/github-modules.test.ts`, `unit/github.test.ts` |
| `transport.ts` | `repo/github-modules.test.ts`, `unit/firstcall.test.ts`, `behaviour/bounded.test.ts` |
| `types.ts` | types only: `npm run typecheck` |

### `channel/src/poller` and `channel/src/watchers`

| module | tests |
|---|---|
| `poller/branch.ts` | `behaviour/poller-paths.test.ts`, `behaviour/own-prs.test.ts` |
| `poller/context.ts` | `repo/poller-modules.test.ts`, `behaviour/poller-paths.test.ts` |
| `poller/handovers.ts` | `behaviour/own-prs.test.ts`, `repo/poller-modules.test.ts` |
| `poller/limits.ts` | `behaviour/bounded.test.ts`, `repo/poller-modules.test.ts` |
| `poller/looks.ts` | `behaviour/poller.test.ts`, `behaviour/poller-paths.test.ts` |
| `poller/loop.ts` | `behaviour/poller.test.ts`, `behaviour/cadence-poller.test.ts` |
| `poller/outbox.ts` | `behaviour/poller.test.ts`, `behaviour/mute.test.ts`, `behaviour/pinned.test.mjs` |
| `poller/part.ts` | `repo/poller-modules.test.ts` |
| `poller/pushes.ts` | `behaviour/cadence-poller.test.ts`, `unit/forks.test.ts` |
| `poller/snapshot.ts` | `behaviour/poller.test.ts`, `repo/poller-modules.test.ts` |
| `watchers/bases.ts` | `behaviour/poller.test.ts`, `repo/poller-modules.test.ts` |
| `watchers/jobs.ts` | `behaviour/poller.test.ts`, `repo/poller-modules.test.ts` |
| `watchers/requests.ts` | `behaviour/poller-paths.test.ts`, `repo/poller-modules.test.ts` |
| `watchers/reviews.ts` | `behaviour/poller-paths.test.ts`, `repo/poller-modules.test.ts` |
| `watchers/scope.ts` | `behaviour/scope-poller.test.ts`, `repo/poller-modules.test.ts` |

### `channel/src/tools`

| module | tests |
|---|---|
| `index.ts` | `unit/tools-registry.test.ts`, `behaviour/tools.test.ts`, `behaviour/pinned.test.mjs` |
| `args.ts` | `behaviour/tools.test.ts`, `behaviour/scope-tools.test.ts` |
| `context.ts` | `behaviour/tools.test.ts`, `unit/forks.test.ts` |
| `schema.ts` | `unit/tools-registry.test.ts`, `behaviour/pinned.test.mjs` |
| `text.ts` | `behaviour/tools.test.ts` |
| `types.ts` | types only: `npm run typecheck` |
| `ci-status.ts` | `behaviour/tools.test.ts`, `unit/forks.test.ts` |
| `list-subscriptions.ts` | `behaviour/tools.test.ts`, `behaviour/scope-tools.test.ts`, `behaviour/mute.test.ts` |
| `mute.ts`, `unmute.ts` | `behaviour/mute.test.ts` |
| `subscribe.ts`, `unsubscribe.ts` | `behaviour/tools.test.ts`, `behaviour/scope-tools.test.ts`, `behaviour/caps.test.ts` |

### `lib`

| module | tests |
|---|---|
| `conclusions.mjs`, `json.mjs`, `private-fs.mjs`, `run.mjs` | `unit/single-sources.test.mjs` |
| `errors.mjs` | `unit/errors.test.mjs`, `unit/single-sources.test.mjs` |
| `github-names.mjs` | `unit/single-sources.test.mjs`, `repo/github-modules.test.ts` |
| `internal-codes.mjs` | `unit/single-sources.test.mjs`, `behaviour/faults.test.ts` |
| `launch.mjs` | `unit/launch.test.mjs`, `hooks/relaunch.test.mjs` |
| `paths.mjs` | `unit/single-sources.test.mjs`, `hooks/readiness.test.mjs` |
| `programs.mjs` | `unit/programs.test.mjs` |
| `proxy.mjs` | `unit/proxy.test.ts` |
| `checks/index.mjs` | `hooks/checks-table.test.mjs`, `hooks/readiness.test.mjs` |
| `checks/environment.mjs`, `checks/repository.mjs` | `hooks/readiness.test.mjs`, `hooks/readiness-pinned.test.mjs` |
| `checks/facts.mjs`, `checks/folders.mjs`, `checks/login.mjs`, `checks/programs.mjs` | `hooks/readiness.test.mjs`, `hooks/readiness-pinned.test.mjs` |
| `readiness/first-call.mjs` | `unit/firstcall.test.ts`, `hooks/readiness.test.mjs` |
| `readiness/gh-hosts.mjs`, `readiness/render.mjs`, `readiness/rows.mjs`, `readiness/setup.mjs`, `readiness/setup-state.mjs`, `readiness/store.mjs` | `hooks/readiness.test.mjs`, `hooks/readiness-pinned.test.mjs` |
| `readiness/host.mjs` | `unit/single-sources.test.mjs`, `hooks/readiness-pinned.test.mjs` |
| `telemetry/policy.mjs`, `telemetry/report.mjs`, `telemetry/sender.mjs` | `unit/telemetry.test.mjs`, `repo/telemetry-modules.test.mjs`; end to end: `bundle/telemetry-bundle.test.mjs` |
| `telemetry/scrub.mjs` | `unit/telemetry-scrub.test.mjs`, `unit/telemetry.test.mjs` |

### `hooks`, `skills` and `scripts`

| module | tests |
|---|---|
| `hooks/pr-created.mjs` | `hooks/hook.test.mjs` |
| `hooks/session-start.mjs` | `hooks/session-start.test.mjs`, `hooks/telemetry-hook.test.mjs`, `hooks/relaunch.test.mjs` |
| `hooks/readiness.mjs` | `hooks/readiness.test.mjs`, `hooks/readiness-pinned.test.mjs` |
| `hooks/node.sh`, `hooks/hooks.json` | `hooks/node-wrapper.test.mjs`, `repo/check-plugin.test.mjs` |
| `skills/setup-github/claude-gh.mjs` | `hooks/claude-gh.test.mjs` |
| the skills' wording | `hooks/sign-in.test.mjs`, `hooks/relaunch.test.mjs`, `behaviour/actions.test.ts` |
| `scripts/check-plugin.mjs` | `repo/check-plugin.test.mjs` |
| `scripts/event-log-summary.mjs` | `scripts/summary.test.mjs` |
| `scripts/summary/analyse.mjs`, `github-audit.mjs`, `read.mjs`, `render.mjs`, `shared.mjs` | `scripts/summary.test.mjs`, `scripts/summary-modules.test.mjs` |

### The rest of `repo/`

`import-graph.test.mjs` reads every module's imports; `readme-discloses.test.mjs` holds the README and the reference
pages to what the code does; `repo-hygiene.test.mjs` holds the CI workflow, the contributing guide and the
repository's settings files.

