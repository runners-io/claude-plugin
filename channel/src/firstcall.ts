/**
 * What GitHub answers, noted for the next launch.
 *
 * Some ways a machine is not ready show only in GitHub's answers: a refused login, a token with no `repo` scope, single
 * sign-on, a certificate that does not verify. A session started without the channel flag is shown no event, so the
 * answers are kept in a small file in the state folder, which the SessionStart hook reads at the next launch.
 *
 * The file holds kinds, counts, times and where the token came from. It holds no token, no response body and no
 * repository or organisation name: an organisation is kept as 16 hex characters of a hash.
 *
 * A good answer takes a refusal off the record. Nothing here can fail a read.
 */
import { clearFirstCall, readFirstCall, recordFirstCall } from "../../lib/readiness/first-call.mjs";
import { ownerKey, projectKey } from "../../lib/readiness/store.mjs";
import type { Observation } from "./github/transport.ts";

/** A kind already on the record is written again at most this often (ms). */
export const WRITE_EVERY_MS = 10 * 60_000;

type Env = Record<string, string | undefined>;

/** The kinds any good answer clears. */
const CLEARED_BY_OK = ["token_rejected", "cert_error"] as const;
/** The kinds a good answer clears only for the organisation that answers. */
const CLEARED_BY_OWNER = ["sso", "forbidden"] as const;

function ownerOf(path: string): string | null {
  const m = /^\/repos\/([^/]+)\//.exec(path) ?? /^\/repos\/([^/]+)$/.exec(path);
  return m ? ownerKey(m[1]) : null;
}

/** Keeps what GitHub's answers say about the login, for the next launch's setup checks. It never throws. */
export class FirstCallRecorder {
  private readonly env: Env;
  private readonly project: string;
  private readonly now: () => number;
  /** When each kind (and, for an organisation's refusal, each organisation) was last written by this process. */
  private readonly wrote = new Map<string, number>();
  /** The record's kinds as last read, each with its organisations: what a good answer could clear. */
  private present = new Map<string, Set<string>>();
  private presentAt = Number.NEGATIVE_INFINITY;

  constructor(env: Env, projectDir: string, now: () => number = Date.now) {
    this.env = env;
    this.project = projectKey(projectDir);
    this.now = now;
  }

  /** Notes one answer: a refusal goes on the record, and a good answer takes the refusals it disproves off it. */
  observe(o: Observation): void {
    try {
      const owner = ownerOf(o.path);
      switch (o.what) {
        case "ok": {
          const present = this.read();
          const clear: string[] = CLEARED_BY_OK.filter((k) => present.has(k));
          if (clear.length) this.clear(clear);
          if (owner) {
            const theirs = CLEARED_BY_OWNER.filter((k) => present.get(k)?.has(owner));
            if (theirs.length) this.clear(theirs, owner);
          }
          // Once on the record, a good answer is not written again until that entry has aged out of it.
          if (!this.read().has("ok")) this.record("ok", o);
          return;
        }
        case "repo_scope":
          if (this.read().has("no_repo_scope")) this.clear(["no_repo_scope"]);
          return;
        case "forbidden":
          // With gh's own login a plain 403 is most often a repository GitHub does not show, which is said elsewhere.
          if (o.source === "env") this.record("forbidden", o, owner);
          return;
        case "sso":
          this.record("sso", o, owner);
          return;
        default:
          this.record(o.what, o);
      }
    } catch {
      // Never a reason to fail a read.
    }
  }

  /** Notes whether this project's repository is a fork: noted under the project, and taken off when it is not one. */
  fork(isFork: boolean): void {
    try {
      const now = this.now();
      if (isFork) recordFirstCall(this.env, "fork", { project: this.project, now });
      else clearFirstCall(this.env, ["fork"], { project: this.project, now });
    } catch {
      // Never a reason to fail a read.
    }
  }

  private record(kind: string, o: Observation, owner: string | null = null): void {
    const now = this.now();
    const key = owner ? `${kind} ${owner}` : kind;
    const last = this.wrote.get(key);
    if (last !== undefined && now - last < WRITE_EVERY_MS) return;
    this.wrote.set(key, now);
    recordFirstCall(this.env, kind, { source: o.source, ...(owner ? { owner } : {}), now });
    this.presentAt = Number.NEGATIVE_INFINITY;
  }

  private clear(kinds: readonly string[], owner?: string): void {
    clearFirstCall(this.env, [...kinds], { ...(owner ? { owner } : {}), now: this.now() });
    for (const k of kinds) this.wrote.delete(owner ? `${k} ${owner}` : k);
    this.presentAt = Number.NEGATIVE_INFINITY;
  }

  /** The record's kinds, read again when this process changed it or the reading is older than WRITE_EVERY_MS. */
  private read(): Map<string, Set<string>> {
    const now = this.now();
    if (now - this.presentAt < WRITE_EVERY_MS) return this.present;
    const record = readFirstCall(this.env, now);
    this.present = new Map(Object.entries(record.kinds).map(([kind, entry]) => [kind, new Set(entry.owners ?? [])]));
    this.presentAt = now;
    return this.present;
  }
}
