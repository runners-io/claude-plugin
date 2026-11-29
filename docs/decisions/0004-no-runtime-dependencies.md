# 0004. No runtime dependencies

## Context

The plugin runs on a developer's machine, in their repository, with their GitHub token in memory. Every package it
loaded at run time would run there too, with the same access, and so would every package those packages load.

What the plugin needs from a library is small: an MCP server over stdio for one capability and six tools, HTTPS
requests, and a tunnel through a proxy.

## Decision

The plugin has no runtime dependencies. The bundle holds only the plugin's own code and imports nothing but Node.js
built-in modules, and a check on every build fails if it imports anything else. The hooks and `lib/` are plain
JavaScript that imports only built-ins and each other.

Where a library would be the usual answer, the plugin writes the small part it needs: the MCP server (`mcp.ts`), the
proxy tunnel (`channel/src/proxy.ts`) and the parsing of `gh`'s account file.

The development tools (esbuild, TypeScript, Node's types, Biome) are pinned to exact versions and installed with
`--ignore-scripts`, so no package's install script runs.

## Consequences

- There is no dependency to audit, update in a hurry or be compromised through at run time.
- The hand-written parts do less than a library would. The proxy code does not speak SOCKS, read a PAC file or do
  NTLM. Where it cannot do what the machine is set up for, it makes no request and says why
  ([0006](0006-proxies-and-certificates.md)).
- Node.js 20 is the floor, and nothing newer may be used in code the hooks run.
