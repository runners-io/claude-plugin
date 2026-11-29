/**
 * One request to GitHub and its answer, as an ApiResult (types.ts).
 *
 * Every GET is sent with the previous answer's ETag. GitHub answers an unchanged resource with 304, which does not
 * count against the 5,000 requests an hour a user gets, so polling a quiet PR costs almost nothing. With a shared
 * store (shared.ts) the machine's sessions share one answer per path, and one rate reading.
 *
 * Nothing here knows what a path holds: the caller's `map` turns GitHub's JSON into the value.
 */
import { sendRefusal } from "../../../lib/proxy.mjs";
import { log } from "../log.ts";
import { graphqlRate } from "../reviews.ts";
import type { LoginStore, SharedStore, Stored } from "../shared.ts";
import { CachedLogin, type Env } from "./auth.ts";
import type { ApiResult, GhAuth, Retry } from "./types.ts";

/** How long one request to GitHub may take before it is given up on. */
const REQUEST_TIMEOUT_MS = 20_000;
/** The wait after a rate-limited answer that names none, and the range a named one is held to. */
export const LIMIT_WAIT_MS = 60_000;
export const LIMIT_WAIT_MIN_MS = 1000;
export const LIMIT_WAIT_MAX_MS = 60 * 60_000;

/** The most paths whose ETag and answer one client keeps: the least recently used goes first. */
export const ETAG_CACHE_MAX = 500;

/** How long a session waits for another session's request to the same path before asking GitHub itself. */
const LEASE_WAIT_MS = 3000;

/** How long a refused client says to wait. The environment is the process's own, so only a restart changes it. */
const REFUSED_FOR_MS = 5 * 60_000;

/** A TLS failure that is about the certificate GitHub's address presented, as Node names them. */
const CERT_ERRORS = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_GET_ISSUER_CERT",
  "CERT_HAS_EXPIRED",
  "CERT_UNTRUSTED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/**
 * What one answer from GitHub says about the login, for the setup checks (firstcall.ts). `token_rejected` is a 401
 * with the same login still in place, `sso` a 403 naming single sign-on, `forbidden` any other 403 that is not a rate
 * limit. `no_repo_scope` and `repo_scope` are what a classic token's scopes say.
 */
export type Observed = "ok" | "token_rejected" | "sso" | "forbidden" | "cert_error" | "no_repo_scope" | "repo_scope";

/** One observation: what the answer said, for which path, with a token from where. */
export interface Observation {
  readonly what: Observed;
  /** The request path: only its owner is ever used, to tell one organisation's refusal from another's. */
  readonly path: string;
  /** Where the token came from: a variable in the environment, or gh's own login. */
  readonly source: "env" | "gh";
}

/** One `x-ratelimit-*` reading: when it was taken, and the reset as epoch milliseconds. */
export type RateReading = { remaining: number; at: number; limit?: number; reset?: number };

/** What a transport is made of: the address, the login reader, fetch, and the seams a client passes on. */
export interface TransportParts {
  readonly base: string;
  readonly readAuth: () => Promise<GhAuth>;
  readonly fetchImpl: typeof fetch;
  readonly shared: SharedStore | null;
  readonly now: () => number;
  readonly observe: (o: Observation) => void;
  readonly env: Env;
}

type OkAuth = Extract<GhAuth, { kind: "ok" }>;
type Known<T> = { etag: string; value: T };

/** One answered GET and what is needed to read it. */
interface Answered<T> {
  readonly res: Response;
  readonly path: string;
  readonly source: "env" | "gh";
  readonly now: number;
  readonly store: LoginStore | null;
  readonly known: Known<T> | undefined;
  readonly map: (json: unknown) => T;
}

/** How long a rate-limited answer says to wait (milliseconds), or undefined when the 403 is not a rate limit. */
export function rateLimitWait(headers: Headers): number | undefined {
  const retryAfter = Number(headers.get("retry-after"));
  if (headers.has("retry-after") && Number.isFinite(retryAfter)) return Math.min(retryAfter * 1000, LIMIT_WAIT_MAX_MS);
  if (headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(headers.get("x-ratelimit-reset"));
    if (Number.isFinite(reset))
      return Math.max(LIMIT_WAIT_MIN_MS, Math.min(reset * 1000 - Date.now(), LIMIT_WAIT_MAX_MS));
    return LIMIT_WAIT_MS;
  }
  return undefined;
}

/**
 * GitHub's secondary rate limits can answer 403 with neither `retry-after` nor `x-ratelimit-remaining: 0`,
 * only a message. GitHub's advice is then to wait at least a minute. Without this the 403 reads as "not visible"
 * and every subscription is dropped.
 */
export async function secondaryLimitWait(res: Response): Promise<number | undefined> {
  try {
    const body = (await res.clone().json()) as { message?: unknown };
    return typeof body.message === "string" && /rate limit/i.test(body.message) ? LIMIT_WAIT_MS : undefined;
  } catch {
    return undefined;
  }
}

/** The REST (`core`) rate reading an answer's headers carry, taken at `now`, or null when they carry none. */
export function coreRate(headers: Headers, now: number): RateReading | null {
  const remaining = Number(headers.get("x-ratelimit-remaining"));
  const resource = headers.get("x-ratelimit-resource");
  const core = resource === null || resource === "core";
  if (!headers.has("x-ratelimit-remaining") || !Number.isFinite(remaining) || !core) return null;
  const header = (name: string) => {
    const n = Number(headers.get(name));
    return headers.has(name) && Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const limit = header("x-ratelimit-limit");
  const resetS = header("x-ratelimit-reset");
  const reset = resetS === undefined ? undefined : resetS * 1000;
  return { remaining, at: now, ...(limit ? { limit } : {}), ...(reset ? { reset } : {}) };
}

/** The token's OAuth scopes from `x-oauth-scopes`, or null when GitHub sent none. */
export function oauthScopes(headers: Headers): string[] | null {
  const scopeHeader = headers.get("x-oauth-scopes");
  if (scopeHeader === null) return null;
  return scopeHeader
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

/** What a request that threw says: a timeout by name, anything else in its own words. */
const failure = (e: Error): string => (e.name === "TimeoutError" ? "GitHub timed out" : e.message);

/** GitHub's REST and GraphQL APIs, asked with the user's login, conditional requests and an optional shared store. */
export class Transport {
  /** The token's OAuth scopes from the last REST answer, or null when GitHub sent none. */
  scopes: string[] | null = null;
  /** Answers since start: 200s, 304s (free), anything else, answers taken from the shared store, GraphQL posts. */
  readonly requests = { ok: 0, not_modified: 0, other: 0, shared: 0, graphql: 0 };
  private ownGraphqlRate: RateReading | null = null;
  private ownRate: RateReading | null = null;
  private readonly cache = new Map<string, Known<unknown>>();
  private store: LoginStore | null = null;
  private readonly auth: CachedLogin;
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly shared: SharedStore | null;
  private readonly now: () => number;
  private readonly observe: (o: Observation) => void;
  private readonly env: Env;

  constructor(parts: TransportParts) {
    this.base = parts.base.replace(/\/+$/, "");
    this.auth = new CachedLogin(parts.readAuth);
    this.fetchImpl = parts.fetchImpl;
    this.shared = parts.shared;
    this.now = parts.now;
    this.observe = parts.observe;
    this.env = parts.env;
  }

  /** How many paths' ETags and answers are kept. */
  get etagEntries(): number {
    return this.cache.size;
  }

  /** The newest REST rate reading on this machine for this login, or null. */
  restRate(): RateReading | null {
    return this.newestRate("rate.json", this.ownRate);
  }

  /** The newest GraphQL rate reading on this machine for this login, or null. */
  graphqlRate(): RateReading | null {
    return this.newestRate("rate-graphql.json", this.ownGraphqlRate);
  }

  /**
   * The newest reading, or null. GitHub refills the limit only at `x-ratelimit-reset`, so a reading is void once
   * that time has passed: a session that backed off and stopped asking would otherwise never see the refill.
   */
  private newestRate(file: string, own: RateReading | null): RateReading | null {
    const other = this.store?.readRate(file, this.now()) ?? null;
    const newest = other && (!own || other.at >= own.at) ? other : own;
    return newest && newest.reset !== undefined && this.now() >= newest.reset ? null : newest;
  }

  /** The login as it stands now: read again when older than five minutes, or when `fresh`. */
  async login(fresh = false): Promise<GhAuth> {
    const { auth, reread } = await this.auth.read(fresh);
    if (reread) this.store = auth.kind === "ok" && this.shared ? this.shared.forLogin(this.base, auth.token) : null;
    return auth;
  }

  /**
   * Why no request is made at all, or null (lib/proxy.mjs sendRefusal): certificate checks are off, so
   * whoever answered as GitHub would be handed the login, or the proxy variable names a proxy the channel cannot use.
   * Asked before the login is read, so gh is not run when there is nowhere to send the token.
   */
  private refused(): Retry | null {
    const refusal = sendRefusal(this.env, this.base);
    return refusal ? { kind: "retry", reason: refusal.reason, afterMs: REFUSED_FOR_MS } : null;
  }

  /**
   * One GET. With a shared store and a freshness window: a stored answer young enough is used as it is (no
   * request); otherwise this session takes the path's lease, or waits briefly for the session that holds it,
   * and asks GitHub with the newest ETag any session stored. Without a store: every call asks GitHub.
   */
  async get<T>(
    path: string,
    freshMs: number,
    map: (json: unknown) => T,
    valid?: (value: unknown) => boolean,
  ): Promise<ApiResult<T>> {
    const refused = this.refused();
    if (refused) return refused;
    const auth = await this.login();
    if (auth.kind !== "ok") return { kind: "auth", auth };
    return this.viaStore<T>(path, freshMs, (store, stored) => this.ask(path, auth, map, store, stored), valid);
  }

  /**
   * One GraphQL query, through the shared store like a GET: GraphQL's own rate reading is recorded apart from
   * REST's (rate-graphql.json), and an answer `parse` finds nothing in is not_found.
   */
  async graphql<T>(
    key: string,
    freshMs: number,
    query: string,
    variables: Record<string, unknown>,
    parse: (body: unknown) => T | null,
  ): Promise<ApiResult<T>> {
    const refused = this.refused();
    if (refused) return refused;
    const auth = await this.login();
    if (auth.kind !== "ok") return { kind: "auth", auth };
    return this.viaStore<T>(key, freshMs, async (store) => {
      const res = await this.post(auth.token, { query, variables });
      if ("kind" in res) return res;
      this.requests.graphql++;
      return this.graphqlAnswer(res, key, parse, store);
    });
  }

  /** GraphQL's POST. It has no conditional form, so no ETag is sent. */
  private async post(
    token: string,
    body: { query: string; variables: Record<string, unknown> },
  ): Promise<Response | Retry> {
    try {
      return await this.fetchImpl(`${this.base.replace(/\/v3$/, "")}/graphql`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "user-agent": "runners-io-claude-channel",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: "error",
      });
    } catch (error) {
      return { kind: "retry", reason: failure(error as Error) };
    }
  }

  /** Reads one GraphQL answer: a refused login, a rate limit, any other status, then the body and its rate. */
  private async graphqlAnswer<T>(
    res: Response,
    key: string,
    parse: (body: unknown) => T | null,
    store: LoginStore | null,
  ): Promise<ApiResult<T>> {
    if (res.status === 401) {
      await res.body?.cancel();
      await this.login(true);
      return { kind: "retry", reason: "GitHub refused the login (HTTP 401)" };
    }
    if (res.status === 403 || res.status === 429) {
      const wait = rateLimitWait(res.headers) ?? (await secondaryLimitWait(res)) ?? LIMIT_WAIT_MS;
      await res.body?.cancel().catch(() => undefined);
      return { kind: "retry", reason: `GitHub rate limit (HTTP ${res.status})`, afterMs: wait };
    }
    if (res.status !== 200) {
      await res.body?.cancel();
      return { kind: "retry", reason: `GitHub answered HTTP ${res.status}` };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return { kind: "retry", reason: "GitHub answered something that is not JSON" };
    }
    const now = this.now();
    const rate = graphqlRate(body);
    if (rate) {
      this.ownGraphqlRate = { remaining: rate.remaining, at: now, limit: rate.limit, reset: rate.reset };
      store?.writeRate(rate.remaining, now, rate.limit, rate.reset, "rate-graphql.json");
    }
    const value = parse(body);
    if (value === null) return { kind: "not_found" };
    store?.write({ path: key, etag: "", value, at: now });
    return { kind: "ok", value };
  }

  /**
   * With a shared store and a freshness window, a stored answer young enough is used as it is; otherwise this
   * session takes the key's lease (or waits briefly for the session that holds it) and runs `fresh`.
   */
  private async viaStore<T>(
    key: string,
    freshMs: number,
    fresh: (store: LoginStore | null, stored: Stored<T> | null) => Promise<ApiResult<T>>,
    valid: (value: unknown) => boolean = () => true,
  ): Promise<ApiResult<T>> {
    const store = freshMs > 0 ? this.store : null;
    if (!store) return fresh(null, null);
    // A stored value of the wrong shape is no value: not used, and its ETag not sent (a 304 would hand it back).
    const read = (): Stored<T> | null => {
      const s = store.read<T>(key, this.now());
      return s && valid(s.value) ? s : null;
    };
    const usable = (): Stored<T> | null => {
      const s = read();
      return s && this.now() - s.at < freshMs ? s : null;
    };
    let hit = usable();
    let release = hit ? null : store.lease(key, this.now());
    const waitUntil = Date.now() + LEASE_WAIT_MS;
    while (!hit && !release && Date.now() < waitUntil) {
      await new Promise((r) => setTimeout(r, 50));
      hit = usable();
      if (!hit) release = store.lease(key, this.now());
    }
    if (!hit && release) hit = usable(); // answered while this session was taking the lease
    if (hit) {
      release?.();
      this.requests.shared++;
      return { kind: "ok", value: hit.value };
    }
    try {
      return await fresh(store, read());
    } finally {
      release?.();
    }
  }

  /** Asks GitHub for one path with the newest ETag this machine holds, and reads the answer. */
  private async ask<T>(
    path: string,
    auth: OkAuth,
    map: (json: unknown) => T,
    store: LoginStore | null,
    stored: Stored<T> | null,
  ): Promise<ApiResult<T>> {
    // The newest ETag on this machine, with the value it stands for: another session's when it is newer.
    const own = this.cached<T>(path);
    const known = stored ? { etag: stored.etag, value: stored.value } : own;
    const res = await this.request(path, auth.token, known?.etag, auth.source);
    if ("kind" in res) return res;
    if (res.status === 401) return this.askAgain(res, path, auth, map);
    const now = this.now();
    this.note(res, path, auth.source, now, store);
    return this.answer({ res, path, source: auth.source, now, store, known, map });
  }

  /** After a 401: reads the login afresh and asks once more with a new token; the same token is a rejected one. */
  private async askAgain<T>(
    res: Response,
    path: string,
    auth: OkAuth,
    map: (json: unknown) => T,
  ): Promise<ApiResult<T>> {
    await res.body?.cancel();
    const fresh = await this.login(true);
    if (fresh.kind !== "ok") return { kind: "auth", auth: fresh };
    if (fresh.token === auth.token) {
      this.observe({ what: "token_rejected", path, source: auth.source });
      return { kind: "auth", auth: { kind: "signed_out" } };
    }
    return this.ask(path, fresh, map, this.store, null);
  }

  /** Records what an answer's status and headers say: the counters, the token's scopes, the login, the rate. */
  private note(res: Response, path: string, source: "env" | "gh", now: number, store: LoginStore | null): void {
    if (res.status === 200) this.requests.ok++;
    else if (res.status === 304) this.requests.not_modified++;
    else this.requests.other++;
    this.scopes = oauthScopes(res.headers);
    if (this.scopes !== null)
      this.observe({ what: this.scopes.includes("repo") ? "repo_scope" : "no_repo_scope", path, source });
    if (res.status === 200 || res.status === 304) this.observe({ what: "ok", path, source });
    const rate = coreRate(res.headers, now);
    if (rate) {
      this.ownRate = rate;
      store?.writeRate(rate.remaining, now, rate.limit, rate.reset);
    }
  }

  /** Reads one GET's answer by its status: unchanged, limited or refused, gone, any other, then the body. */
  private async answer<T>(a: Answered<T>): Promise<ApiResult<T>> {
    const { res, path, now, store, known } = a;
    if (res.status === 304 && known) {
      await res.body?.cancel().catch(() => undefined);
      store?.write({ path, etag: known.etag, value: known.value, at: now });
      return { kind: "ok", value: known.value };
    }
    if (res.status === 403 || res.status === 429) return this.limited(res, path, a.source);
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel();
      return { kind: "not_found" };
    }
    if (res.status !== 200) {
      await res.body?.cancel();
      return { kind: "retry", reason: `GitHub answered HTTP ${res.status}` };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return { kind: "retry", reason: "GitHub answered something that is not JSON" };
    }
    const value = a.map(body);
    const etag = res.headers.get("etag");
    if (etag) {
      this.remember(path, { etag, value });
      store?.write({ path, etag, value, at: now });
    }
    return { kind: "ok", value };
  }

  /** A 403 or 429: a rate limit says how long to wait; any other 403 is "this login cannot see it". */
  private async limited(res: Response, path: string, source: "env" | "gh"): Promise<ApiResult<never>> {
    const wait = rateLimitWait(res.headers) ?? (await secondaryLimitWait(res));
    await res.body?.cancel().catch(() => undefined);
    if (wait !== undefined) return { kind: "retry", reason: `GitHub rate limit (HTTP ${res.status})`, afterMs: wait };
    if (res.status === 403) this.observe({ what: res.headers.has("x-github-sso") ? "sso" : "forbidden", path, source });
    return { kind: "not_found" };
  }

  /** The path's ETag and answer, marked as used just now. */
  private cached<T>(path: string): Known<T> | undefined {
    const hit = this.cache.get(path);
    if (!hit) return undefined;
    this.cache.delete(path);
    this.cache.set(path, hit);
    return hit as Known<T>;
  }

  /**
   * Keeps a path's ETag and answer, and drops the least recently used past ETAG_CACHE_MAX: every head commit's runs,
   * every run's jobs and every pull request read is a path, so a long session would otherwise grow without bound.
   */
  private remember(path: string, entry: Known<unknown>): void {
    this.cache.delete(path);
    this.cache.set(path, entry);
    while (this.cache.size > ETAG_CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  /** The conditional GET itself: the login, the API version, and the ETag when one is known. */
  private async request(
    path: string,
    token: string,
    etag: string | undefined,
    source: "env" | "gh",
  ): Promise<Response | Retry> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "runners-io-claude-channel",
    };
    if (etag) headers["if-none-match"] = etag;
    try {
      return await this.fetchImpl(`${this.base}${path}`, {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: "error",
      });
    } catch (error) {
      const e = error as Error & { cause?: { code?: unknown } };
      log(`GitHub request failed: ${e.name === "TimeoutError" ? "timed out" : e.message}`);
      // fetch reports a TLS failure as "fetch failed", with Node's own code on the cause.
      const code = e.cause?.code;
      if (typeof code === "string" && CERT_ERRORS.has(code)) this.observe({ what: "cert_error", path, source });
      return { kind: "retry", reason: failure(e) };
    }
  }
}
