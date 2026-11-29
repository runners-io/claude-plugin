# 0003. The channel's bundle is committed

## Context

Claude Code installs a plugin by copying its repository at a tag. It runs no install step. The channel is written in
TypeScript across many modules, and Node.js 20 cannot run TypeScript.

The plugin could ask the user to run a build, or run one itself at first launch. Either would download a compiler
and its dependencies onto every user's machine and run them there.

## Decision

The channel is bundled into one JavaScript file, `channel/dist/runners-io-channel.mjs`, and that file is committed.
What is installed is what runs. The build tools are development dependencies only.

A committed build can drift from its source, or hold something its source does not. So:

- CI rebuilds the bundle from the committed source and fails unless the result is identical to the committed file.
- The build is reproducible: the same source and the same pinned tools give the same bytes.
- The published tree's bundle is rebuilt from the published source before it is released.

## Consequences

- Installing the plugin downloads and runs nothing but the plugin.
- Anyone can check the bundle: `npm ci --ignore-scripts && npm run build && git diff --exit-code dist/`.
- Every change to `channel/src` or `lib/` comes with a rebuilt bundle in the same commit. The bundle is marked as
  generated, so a review shows the source.
- A release is a tag that is never moved, so an installed version always matches a commit that passed CI.
