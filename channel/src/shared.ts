/**
 * The machine-wide store that lets several Claude Code sessions with this channel share their GitHub reads.
 *
 * A request path is asked of GitHub at most once per freshness window on this machine. The session that finds a
 * stored answer too old takes that path's lease (a lock file holding its pid), asks GitHub with the stored ETag and
 * writes the answer back. Every other session reads the stored answer. A lease whose process is gone, or that is
 * older than LEASE_MS, is taken over.
 *
 * There is one store per GitHub login (the API address and the token, hashed), in a 0700 folder with 0600 files. It
 * holds no token and no response body, but its fields name private repositories, so a folder that is a symlink or is
 * not owned by this user is refused. Any process of this user can write the folder, so nothing read back is trusted
 * for its shape. Any failure falls back to asking GitHub directly.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../../lib/errors.mjs";
import { cacheRoot } from "../../lib/paths.mjs";
import { requireOwnFolder, writeFileAtomic } from "../../lib/private-fs.mjs";
import { log } from "./log.ts";

/** Raised whenever what a stored entry holds changes; it is part of each login's folder name. */
export const STORE_FORMAT = 1;
/** A lease older than this is taken over even if its process looks alive (a pid can be reused). */
export const LEASE_MS = 30_000;
/** Stored answers are deleted once they are this old. */
const PRUNE_MS = 24 * 60 * 60_000;
/**
 * How far ahead of this clock (ms) a stored time may be and still be believed. A time further ahead would keep an
 * entry fresh or a lease held for ever, so the entry is dropped.
 */
export const FUTURE_SKEW_MS = 60_000;

/** One stored GitHub answer: the fields the channel reads and the ETag, never the response body. */
export interface Stored<T = unknown> {
  readonly path: string;
  readonly etag: string;
  readonly value: T;
  /** When GitHub last answered for this path (a 200 or a 304), on the asker's clock. */
  readonly at: number;
}

/** Where sessions share their GitHub reads: the plugin's cache folder (lib/paths.mjs). */
export const defaultSharedRoot = cacheRoot;

/** The cache folder's stores, one per GitHub login. */
export class SharedStore {
  private readonly root: string;
  private readonly uid: number | undefined;
  private readonly logins = new Map<string, LoginStore | null>();

  /** `uid` is the user the folders must belong to: this process's, unless a test says otherwise. */
  constructor(root: string, options: { uid?: number } = {}) {
    this.root = root;
    this.uid = options.uid ?? process.getuid?.();
  }

  /** The file name a request path is stored under. */
  keyFor(path: string): string {
    return createHash("sha256").update(path).digest("hex").slice(0, 24);
  }

  /** The store for one login, or null when it cannot be used (the session then asks GitHub itself). */
  forLogin(apiBase: string, token: string): LoginStore | null {
    const id = `v${STORE_FORMAT}-${createHash("sha256").update(`${apiBase}\n${token}`).digest("hex").slice(0, 20)}`;
    if (this.logins.has(id)) return this.logins.get(id) ?? null;
    let store: LoginStore | null = null;
    try {
      const dir = join(this.root, id);
      mkdirSync(this.root, { recursive: true, mode: 0o700 });
      requireOwnFolder(this.root, this.uid); // before anything is created inside it
      try {
        mkdirSync(dir, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      requireOwnFolder(dir, this.uid);
      chmodSync(this.root, 0o700);
      chmodSync(dir, 0o700);
      store = new LoginStore(dir, (path) => this.keyFor(path));
      store.prune(Date.now());
      this.pruneLogins(id, Date.now());
    } catch (error) {
      log(`the shared store cannot be used, so this session asks GitHub itself: ${errorMessage(error)}`);
    }
    this.logins.set(id, store);
    return store;
  }

  /** Deletes the other logins' folders (and any old format's) in which nothing has been written for a day. */
  private pruneLogins(keep: string, now: number): void {
    for (const name of readdirSync(this.root)) {
      if (name === keep || !/^v\d+-[0-9a-f]{20}$|^[0-9a-f]{20}$/.test(name)) continue;
      const dir = join(this.root, name);
      try {
        const s = lstatSync(dir);
        if (!s.isDirectory() || s.isSymbolicLink() || (this.uid !== undefined && s.uid !== this.uid)) continue;
        const newest = Math.max(s.mtimeMs, ...readdirSync(dir).map((f) => lstatSync(join(dir, f)).mtimeMs));
        if (now - newest > PRUNE_MS) rmSync(dir, { recursive: true, force: true });
      } catch {
        // Another session may be pruning the same folder: skip what cannot be read or removed.
      }
    }
  }
}

/** One login's stored answers, leases and rate readings. */
export class LoginStore {
  readonly dir: string;
  private readonly keyFor: (path: string) => string;

  constructor(dir: string, keyFor: (path: string) => string) {
    this.dir = dir;
    this.keyFor = keyFor;
  }

  /** The stored answer for `path`, or null: none, unreadable, another path's, or dated past `now` + FUTURE_SKEW_MS. */
  read<T>(path: string, now = Date.now()): Stored<T> | null {
    try {
      const s = JSON.parse(readFileSync(join(this.dir, `${this.keyFor(path)}.json`), "utf8")) as Stored<T>;
      const plain = s && s.path === path && typeof s.etag === "string" && Number.isFinite(s.at) && "value" in s;
      return plain && s.at <= now + FUTURE_SKEW_MS ? s : null;
    } catch {
      return null;
    }
  }

  write(entry: Stored): void {
    this.atomic(`${this.keyFor(entry.path)}.json`, JSON.stringify(entry));
  }

  /** Takes the path's lease; returns its release, or null while another live process holds it. */
  lease(path: string, now: number): (() => void) | null {
    const file = join(this.dir, `${this.keyFor(path)}.lock`);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        writeFileSync(file, JSON.stringify({ pid: process.pid, at: now }), { flag: "wx", mode: 0o600 });
        return () => {
          try {
            const held = JSON.parse(readFileSync(file, "utf8")) as { pid?: number; at?: number };
            if (held.pid === process.pid && held.at === now) unlinkSync(file);
          } catch {
            // The lease is already gone or taken over: nothing to release.
          }
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          // No lease is to be had here, so the caller asks anyway and has nothing to release.
          return () => {
            // Nothing was taken.
          };
        }
      }
      let held: { pid?: number; at?: number } = {};
      try {
        held = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        // An unreadable lease counts as abandoned below.
      }
      const abandoned =
        typeof held.at !== "number" || now - held.at > LEASE_MS || held.at > now + FUTURE_SKEW_MS || !alive(held.pid);
      if (!abandoned) return null;
      try {
        unlinkSync(file);
      } catch {
        // Another session removed it first.
      }
    }
    return null;
  }

  /**
   * The stored rate reading. `file` is rate.json for REST's budget and rate-graphql.json for GraphQL's, which is
   * separate. A reading dated past `now` + FUTURE_SKEW_MS is null.
   */
  readRate(
    file = "rate.json",
    now = Date.now(),
  ): { remaining: number; at: number; limit?: number; reset?: number } | null {
    try {
      const r = JSON.parse(readFileSync(join(this.dir, file), "utf8")) as {
        remaining?: unknown;
        at?: unknown;
        limit?: unknown;
        reset?: unknown;
      };
      if (typeof r.remaining !== "number" || typeof r.at !== "number" || !Number.isFinite(r.at)) return null;
      if (r.at > now + FUTURE_SKEW_MS) return null;
      return {
        remaining: r.remaining,
        at: r.at,
        ...(typeof r.limit === "number" ? { limit: r.limit } : {}),
        ...(typeof r.reset === "number" ? { reset: r.reset } : {}),
      };
    } catch {
      return null;
    }
  }

  writeRate(remaining: number, at: number, limit?: number, reset?: number, file = "rate.json"): void {
    this.atomic(file, JSON.stringify({ remaining, at, limit, reset }));
  }

  prune(now: number): void {
    for (const name of readdirSync(this.dir)) {
      const p = join(this.dir, name);
      try {
        if (now - statSync(p).mtimeMs > PRUNE_MS) unlinkSync(p);
      } catch {
        // Another session removed it first.
      }
    }
  }

  private atomic(name: string, text: string): void {
    try {
      writeFileAtomic(join(this.dir, name), text);
    } catch (error) {
      log(`could not write to the shared store: ${errorMessage(error)}`);
    }
  }
}

function alive(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"; // alive, but another user's
  }
}
