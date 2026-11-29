# 0009. Sessions on one machine share their GitHub reads

## Context

A user gets a fixed number of GitHub API requests an hour, counted per login. People run several Claude Code
sessions at once, often on the same repository. If each session's channel asked GitHub on its own, six sessions
watching one pull request would cost six times the requests, against the one limit that `gh` and every other tool
on the machine also draw from.

## Decision

Requests are kept few in three ways.

1. **Conditional requests.** Every GET carries the last answer's ETag. An unchanged resource answers 304, which does
   not count against the limit.
2. **A pace per pull request.** One with CI running is looked at every pass. One that is waiting is looked at every
   minute. One that has finished is looked at every two to five minutes. The pace stretches as the limit runs low,
   and reading stops before it runs out.
3. **A store shared between sessions.** The session that needs a path whose stored answer is too old takes that
   path's lease, asks GitHub and writes the answer back. Every other session reads the stored answer and makes no
   request.

The store is a folder under the cache folder, one per login, since two logins can see different repositories. It
holds the fields the channel reads, the ETag and the limit left. It holds no token and no response body.

## Consequences

- Those fields still name private repositories, branches and workflows. The folder is 0700 with 0600 files, a folder
  that is a symlink or another user's is refused, and a login's folder unused for a day is deleted.
- Any process of the user's can write the folder, so nothing read from it is trusted for its shape.
- A lease whose process has gone, or that is too old, is taken over. A session that dies holding one stops nobody.
- Anything that goes wrong with the store is not an outage: the session asks GitHub itself.
