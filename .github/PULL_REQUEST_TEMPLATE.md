<!--
Thank you. Two things to know before you open this:

- A pull request here is a proposal. An accepted change is landed in the source repository by a maintainer, with a
  Co-authored-by line crediting you, and reaches this repository in the next release. See CONTRIBUTING.md.
- The CI check on a pull request from a fork fails at its first step by design. It says nothing about your change.

For a vulnerability, do not open a pull request: https://github.com/runners-io/claude-plugin/security/advisories/new
-->

## What this changes

<!-- What the change does, in a sentence or two. -->

## Why

<!-- The problem it solves. Link an issue if there is one. -->

## How it was checked

- [ ] `npm run check` passes in `channel/` on Node.js 24
- [ ] `npm run test:node20` passes on Node.js 20, if the change touches `hooks/`, `lib/` or the bundle
- [ ] the bundle is rebuilt and committed, if the change touches `channel/src` or `lib/`
- [ ] the version is raised (`node scripts/check-plugin.mjs` says where)
- [ ] the change is in `CHANGELOG.md`, if a user would notice it

## Anything a reviewer should know

<!-- A trade-off you made, something you were unsure of, or what you left out. -->
