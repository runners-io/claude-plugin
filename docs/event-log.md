# The event log

An optional local record of what the channel did, and the script that reads it.

With `RUNNERS_IO_EVENT_LOG_DIR` set, the channel writes one JSON line per record to
`<dir>/runners-io-events/<UTC date>.jsonl`, and deletes files older than 14 days there. A record is one of these:

- each event it pushed or held back, with the time from GitHub's own timestamp to the push;
- each subscription and why it ended;
- each API error or setup problem;
- each change in the rate-limit backoff (slowed, paused, normal again);
- a heartbeat every five minutes, with the requests made and the rate limit left, including while it waits for a
  rate-limit reset (`waiting_ms` says how long is left).

It holds no token and no response body, and it stays on your disk: nothing reads it but you. The channel refuses a
directory, or a `runners-io-events` folder in it, that is a symlink or belongs to another user, and then writes no log
(one line on stderr says so). It creates, changes and prunes nothing in your directory but that folder, which is 0700,
with 0600 files that it never writes through a symlink.

```bash
node scripts/event-log-summary.mjs --dir "$RUNNERS_IO_EVENT_LOG_DIR" --since 24h            # counts, latency, errors, gaps
node scripts/event-log-summary.mjs --dir "$RUNNERS_IO_EVENT_LOG_DIR" --since 24h --github   # and check against GitHub
```

`--github` uses your `gh` login to ask GitHub what happened on each pull request the log says was watched, and lists
as a miss any failed run, close or merge, label or draft change, flaky re-run, base-branch turn, approval, request for
changes or new review thread that no session was sent. It prints how many requests it made, and stops with "could not
evaluate" (exit 2) when the login has fewer than 1,500 requests left (`--github-floor`), so it never spends what your
other sessions and tools need. Merge conflicts, resolved threads and "ready to merge" are not checked, because GitHub
keeps no history of them. A change overtaken before the channel's next look could see it is counted as overtaken, not
missed. The script exits 0 when it finds nothing, 1 on a miss, a gap or an error, and 2 when it could not evaluate.
