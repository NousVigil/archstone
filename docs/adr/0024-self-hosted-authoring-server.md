# ADR-0024: The Authoring Server Is Self-Hosted, and a Person Approves What It Does

**Status:** ✅ Accepted (2026-12-02) — nothing described here is built yet
**Date:** 2026-12-02
**Deciders:** Adrian Bratulescu
**Related:** [ADR-0005](0005-open-core-boundary-artifact-guarantee.md) · [ADR-0008](0008-undeclared-provider-data-never-reaches-a-model.md) · [CDL Specification](../cdl-specification.md)

---

## Context

`archstone init` drafts a manifest from the sources it can read. For any other source, a person
writes CDL by hand. An assistant such as ChatGPT or Claude can read an API document and draft the
manifest, but from a chat window it cannot compile it, record a contract or verify it.

The goal: a person authors a verified manifest, with their own assistant, on their own server,
without an account.

"Self-hosted" here means a network service on the operator's own infrastructure, added to the
assistant as a remote connector. A local process over stdio does not meet that: web and mobile
chat clients connect to a URL.

Four facts shape the design.

- **A model writes the bindings, after reading documents nobody has vetted.** A binding decides
  where a request goes and which environment variables travel with it.
- **The server sits inside the operator's network**, possibly next to databases and a cloud
  metadata endpoint, and it is reachable from the internet.
- **`effect` is human-confirmed, never inferred.** If a tool argument written by a model can
  confirm it, that guarantee is false.
- **Chat connectors sign in with OAuth.** Per vendor documentation at the date of this record,
  ChatGPT [cannot present a custom API key](https://developers.openai.com/apps-sdk/build/auth), and
  Claude's web, desktop and mobile clients
  [use OAuth by default](https://claude.com/docs/connectors/building/authentication), with a static
  header in limited beta.

## Decision

A new command, `archstone author`, in `@archstone/cli`, starts the authoring server. Command, flag
and tool names other than those this record rules out may still change during implementation. The
commitments below may not.

### D-1 — A tool surface over the compiler, not an emitter

The server exposes a static, hand-defined list of authoring tools: read the CDL resources, read and
write manifest files, compile, diff, propose a draft from a source `init` supports, record a
contract, verify, and read the outcome of an approved action. The list is never derived from an IR
and never appears in a served manifest.

CDL, its schemas, the compiler, the IR and the emitters do not change for it. The tools wrap what
the CLI already ships; there is no second compiler, recorder or verifier. Results carry names,
paths and types, never response values. No tool accepts a response, a fingerprint or a verdict as
an argument.

### D-2 — Self-hosted, free, no account

The server runs on the operator's machine, from the Apache-2.0 package. It needs no Archstone
account or key, makes no call to Archstone and sends no telemetry. Signing in to it requires no
outbound call. The only outbound connections are the ones a person approved (D-5).

It is free, and under [ADR-0005](0005-open-core-boundary-artifact-guarantee.md) commitment 2 it
stays free. `build`, `serve` and `verify` do not change.

It serves **one operator**: one manifest directory, one passphrase.

### D-3 — Stateless Streamable HTTP, protected in transit

One endpoint, MCP Streamable HTTP with JSON responses, a fresh server per request, no sessions and
no stdio mode. It binds to loopback by default. Listening anywhere else requires either a TLS
certificate or an explicit declaration that a TLS proxy sits in front; without one of the two it
does not start. `Host` and `Origin` are checked against the configured public URL.

Requests are stateless, but the server is not: pending approvals are held in memory, and OAuth
client registrations, refresh-token hashes and a passphrase verifier are kept in a state directory
outside the manifest directory.

### D-4 — An embedded single-operator OAuth server

Authentication is mandatory and no option turns it off. The server embeds a minimal OAuth 2.1
authorization server: authorization code with PKCE, Dynamic Client Registration, the discovery
metadata, and a consent screen that requires a passphrase the operator sets. Redirect URIs are
restricted to a known list, refresh tokens rotate, passphrase attempts are throttled, and a grant
can be revoked. An optional static bearer token serves clients that can send a header. The protocol
handling comes from the MCP SDK where it provides it.

This is access control for one operator. It is **not** an identity broker: it issues no end-user
identity, never populates `CallerContext`, and stays out of the runtime and the IR. This record
does not offer the same sign-in to any other command; doing so needs its own decision.

### D-5 — A person approves effects and live calls, outside the model

Anything that would send a request, open a database connection, confirm an `effect`, replace a
recorded contract or declare a manifest verified creates a pending action. A person opens an
approval page on the server, enters the operator passphrase, reads what will happen (method,
destination host, effect, variable names, input, files to be written) and approves or declines. The
server then executes exactly what was shown, once, and aborts if the files changed in between.

The passphrase is never issued to a client. An access token or the static token cannot approve
anything, and **there is no approve tool**. A client's own tool-approval prompt does not count: it
may remember the answer, or not ask at all.

Approval does not widen what may be called. A capability that is not `read` is never called. `GET`
and `HEAD` need one approval, `POST` needs a second explicit confirmation, and `PUT`, `PATCH` and
`DELETE` are never sent.

### D-6 — Only what the operator listed at start can leave

- **Environment variables are allow-listed by name.** Bindings can resolve only the listed ones.
  Database connection variables are a separate list and are never substituted into an HTTP request.
  The server's own secrets can never be listed.
- **HTTP destinations are allow-listed by host.** With no host listed, nothing is sent. Link-local,
  metadata, unspecified and multicast addresses are always refused; private and loopback addresses
  are reachable only for an exactly listed host. The check applies to the address actually
  connected to. Redirects are not followed, and requests have a time limit and a response size cap.

Nothing a client sends can change either list.

### D-7 — No serve, publish or deploy tool

The server authors files. It has no tool to serve, deploy, publish, roll back, rotate a secret or
set an effect. Putting a manifest into service stays an action the operator takes outside the chat.

## Alternatives rejected

| Alternative | Why rejected |
|---|---|
| A local stdio server | Web and mobile chat clients cannot add it, and it would need a second confirmation design. |
| Generate the authoring tools from a CDL manifest | CDL describes business capabilities; it cannot express file writes or approval. |
| A static token only | Excludes ChatGPT and most Claude chat users. |
| No authentication | An internet-facing service that writes files and holds credentials. |
| An external identity provider | A second system to run, for one person. |
| Confirm through MCP elicitation | A stateless server has no route for it, client support is uneven, and whoever holds a stolen credential could answer it from their own client. |
| Confirm through a tool argument | The model writes the argument. |
| Confirm at a terminal only | Unusable from a phone, and needs a second channel into the running server. |
| Pass the whole process environment to bindings | A model-written binding could send any secret on the machine anywhere. |
| Refuse every private address | Self-hosted backends are usually private. |
| A `serve` or `publish` tool | Would let a chat put into service what it has just written. |
| Several operators | Needs per-user identity, directories, secrets and approvals: a much larger design. |

## Consequences

**Accepted:**

- The embedded authorization server is the largest new security surface in this design. It needs
  its own negative tests and a security review before the command ships in a release.
- The operator must make the server reachable from the assistant vendor's cloud, and run TLS.
- Every live step interrupts the chat, and the person has to leave it to approve.
- A recorded contract or a "verified" result means a request was replayed and matched. It does not
  mean a field is mapped to the right business meaning.

**Risks that remain:**

- **R-1 — Approval fatigue.** A person may approve without reading. The limits of D-5 and D-6 hold
  regardless of what was approved.
- **R-2 — An allowed variable can be sent to a different allowed host.** The lists are not paired;
  the approval page shows both.
- **R-3 — A stolen connector credential** cannot approve, but can read and edit manifest files and
  queue requests the operator will see. Revoke the grant.
- **R-4 — A passphrase phished** by a look-alike link would allow approvals. It is the secret to
  protect.
- **R-5 — A side-effecting `GET` declared `read`** would be called once approved. The page shows the
  method and destination; only the author knows what the endpoint does.

**Out of scope:** multi-user operation, hosting the server for others, and publishing a container
image.
