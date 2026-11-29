# Releases

How a release of the plugin is made, and what its tag promises.

## What a release is

- **A version.** Every change to the plugin raises its version, in every file that names one. An installed copy is
  cached by its version, so a change under an old version would reach nobody.
- **A commit that passed CI.** The commit is checked before `main` moves to it: the lint, the typecheck, the bundle
  rebuilt and compared with the committed one, and the tests on the newest and the oldest supported Node.js.
- **A tag, `v<version>`, that is never moved.** An install pinned to a tag gets that commit for as long as the tag
  exists.
- **A GitHub Release** whose notes are that version's section of [the changelog](../CHANGELOG.md).

`main` moves only when a release is published. It never holds work in progress, so an install that follows `main`
gets each release and nothing between releases.

This repository is published from a source tree kept elsewhere, and takes no commits of its own. Every commit and tag
here is made by `runners.io <noreply@runners.io>`.

## One exception to "a tag is never moved"

Before `v0.3.0` this repository's history was rewritten once, to take an email address out of one commit's author
details. Every tag from `v0.2.1` to `v0.2.10` was cut again on a new commit. The files in each release are
byte-for-byte what they were, and only the commit ids changed.
