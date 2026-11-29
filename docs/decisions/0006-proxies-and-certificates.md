# 0006. Behind a proxy or a failed certificate check, fail closed

## Context

Many developers work behind a company proxy, named by `HTTPS_PROXY` and bypassed for the hosts in `NO_PROXY`. Node's
`fetch` does not read those variables on Node.js 20, and reads them on later versions only when told to. So `gh`
would reach GitHub while the channel, beside it, could not.

Some machines also run with certificate checks switched off (`NODE_TLS_REJECT_UNAUTHORIZED=0`), usually to get past
a proxy that inspects HTTPS.

## Decision

The channel reads the proxy variables the way `gh` and `curl` do. Where a proxy applies, it opens a CONNECT tunnel
to GitHub through it and does the TLS handshake with GitHub inside the tunnel. The proxy's own login goes to the
proxy and nowhere else. The GitHub token goes to GitHub and is never in anything the proxy can read. With no proxy
variable set, or where Node.js reads the variables itself, Node's own `fetch` is used unchanged.

Two cases make no request at all:

- **A proxy the channel cannot use** (SOCKS, or a variable that is not an address). Going straight to GitHub would
  walk around the proxy the user was told to use.
- **Certificate checks switched off.** The token would be sent to whoever answers.

In both, the setup checks say what is wrong and what to set. A company's own root certificate is added the usual
way, with `NODE_EXTRA_CA_CERTS`.

## Consequences

- One tunnel is opened per request and closed with it. A kept-alive tunnel would save a handshake, but a proxy closes
  idle connections on its own clock, and the channel asks only a few times a minute.
- `ALL_PROXY`, PAC files, NTLM and Kerberos are not supported.
- The telemetry follows the same rule: no usable route, no message.
