type Env = Record<string, string | undefined>;

/** A proxy the channel can use: http:// or https://. */
export interface HttpProxy {
  readonly protocol: "http:" | "https:";
  /** The proxy's host, an IPv6 address without its brackets. */
  readonly hostname: string;
  readonly port: number;
  /** `user:password` for the proxy's own login, or null. Never put into a sentence, a log line or a file. */
  readonly auth: string | null;
  /** The proxy's host and port, with no login: the only part that is ever shown. */
  readonly display: string;
}

/** The way to a target: straight there, through a proxy, or by a proxy variable the channel cannot use. */
export type Route =
  | { readonly kind: "direct"; readonly why: "unset" }
  | { readonly kind: "direct"; readonly why: "no_proxy"; readonly variable: string }
  | { readonly kind: "proxy"; readonly variable: string; readonly proxy: HttpProxy }
  | { readonly kind: "unusable"; readonly variable: string };

/** The variable that names the proxy for GitHub, or null when none is set. */
export function proxyVariable(env?: Env): string | null;
/** Whether this Node.js reads the proxy variables itself (NODE_USE_ENV_PROXY=1 on a Node that knows it). */
export function nodeProxiesItself(env?: Env, version?: string): boolean;
/** A proxy address as the channel can use it, or null (SOCKS, or not an address). */
export function parseProxy(raw: unknown): HttpProxy | null;
/** Whether a no_proxy list names this host and port. */
export function bypassed(noProxy: unknown, hostname: string, port: number): boolean;
/** The way to `target`, by default https://api.github.com. */
export function proxyFor(env?: Env, target?: string): Route;

/** Why no request may be made. `reason` is one sentence fit to show: it never holds a variable's value. */
export type Refusal =
  | { readonly why: "tls_checks_off"; readonly reason: string }
  | { readonly why: "proxy_unusable"; readonly variable: string; readonly reason: string };

/** Whether NODE_TLS_REJECT_UNAUTHORIZED=0 has switched certificate checks off. */
export function tlsChecksOff(env?: Env): boolean;
/** Why no request to `target` may be made (certificate checks off, a proxy that cannot be used), or null. */
export function sendRefusal(env?: Env, target?: string, options?: { login?: boolean }): Refusal | null;
/** Whether the plugin reads github.com (RUNNERS_IO_GITHUB_API unset or naming api.github.com), not another host. */
export function readsGitHubCom(env?: Env): boolean;
