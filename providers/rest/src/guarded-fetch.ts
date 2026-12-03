// @archstone/provider-rest/guarded-fetch — a `FetchLike` that limits where a request may go.
//
// For a caller that runs a binding it does not fully trust: pass the result as
// `InvokeOptions.fetchImpl`. `invokeRest`'s own defaults are unchanged.
//
// NODE-ONLY, and deliberately a separate subpath: the package root is imported by edge-safe
// surfaces and must never reach this module (it imports node:http, node:https, node:dns).
//
// What it enforces, per request:
//   - `http:`/`https:` only, no credentials in the URL;
//   - the host is on the list (exact, or a `*.suffix` entry), before any name is resolved;
//   - every resolved address is acceptable (see `./address`); private and loopback addresses only
//     for an exactly listed host; the connection goes to those addresses and no others, because
//     the socket's lookup answers from the checked list instead of resolving again;
//   - plain `http:` only to private or loopback addresses;
//   - no redirect, one deadline for the whole exchange, a cap on the response body, no content
//     encoding, a fresh connection with no shared agent and no proxy, and a `Host` header taken
//     from the URL.
//
// Every error it raises carries a stable `code` and a fixed message: no URL, host, address,
// header or body text, so nothing here can reach a result or a log line.

import { lookup as dnsLookup } from "node:dns/promises";
import { Agent as HttpAgent, request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import type { FetchLike } from "@archstone/emitter-support";
import { classifyAddress } from "./address";
import { hostMatchesPattern } from "./host-pattern";

export type { FetchLike } from "@archstone/emitter-support";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

const MESSAGES = {
  EINVALIDURL: "the request URL is not valid",
  ESCHEMEREFUSED: "only http and https are allowed",
  EURLCREDENTIALS: "credentials in the URL are not allowed",
  EUNSUPPORTEDREQUEST: "the request cannot be sent",
  EHOSTNOTLISTED: "the host is not on the allowed list",
  EADDRESSREFUSED: "the host resolves to an address that is not allowed",
  EPLAINTEXTREFUSED: "plain http is allowed only to a private or loopback address",
  EREDIRECTREFUSED: "the response is a redirect, which is never followed",
  ERESPONSETOOLARGE: "the response body is over the size limit",
  ECONTENTENCODING: "the response body is encoded",
  EBADSTATUS: "the response status is not usable",
  ETIMEDOUT: "the request did not finish in time",
} as const;

/**
 * The codes this module raises on its own account. A transport failure keeps its own code
 * (`ENOTFOUND`, `ECONNREFUSED`, …); a certificate failure is `ECERTREFUSED` where Node's code is
 * not errno-shaped, and anything else is `EREQUESTFAILED`.
 */
export type GuardedFetchErrorCode = keyof typeof MESSAGES;

export class GuardedFetchError extends Error {
  override readonly name = "GuardedFetchError";
  constructor(readonly code: string) {
    super(`guarded fetch: ${Object.hasOwn(MESSAGES, code) ? MESSAGES[code as GuardedFetchErrorCode] : "transport failure"}`);
  }
}

export interface GuardedFetchOptions {
  /** Hosts a request may go to: an exact hostname or IP literal, or `*.suffix` for any
   *  subdomain. Empty means nothing is sent. A wildcard never grants a private address. */
  allowedHosts: readonly string[];
  /** Deadline for the whole exchange. Can only be lowered from 30 000 ms. */
  timeoutMs?: number;
  /** Response body cap in bytes. Can only be lowered from 5 MiB. */
  maxResponseBytes?: number;
  /** Replaces the system resolver. Its answers are checked exactly like the system's. */
  resolveHost?: (hostname: string) => Promise<readonly string[]>;
}

async function systemResolve(hostname: string): Promise<string[]> {
  return (await dnsLookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
}

function lowered(value: number | undefined, ceiling: number, name: string): number {
  if (value === undefined) return ceiling;
  if (!(value > 0 && value <= ceiling)) throw new RangeError(`${name} must be above 0 and at most ${ceiling}`);
  return value;
}

const unbracketed = (host: string): string => host.replace(/^\[(.*)\]$/, "$1");

/** Never carries the original error: its message can name a host, an address and a port. */
function transportError(err: unknown): GuardedFetchError {
  if (err instanceof GuardedFetchError) return err;
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== "string") return new GuardedFetchError("EREQUESTFAILED");
  if (/^E[A-Z0-9_]{1,31}$/.test(code)) return new GuardedFetchError(code);
  return new GuardedFetchError(/CERT|ISSUER|SIGNATURE|SSL/.test(code) ? "ECERTREFUSED" : "EREQUESTFAILED");
}

/** Headers that frame the message or steer the connection: set here or not at all. A
 *  caller-supplied `Host` would address a different virtual host than the listed one. */
const OWNED_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "expect",
  "te",
  "trailer",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "accept-encoding",
]);

interface Exchange {
  url: URL;
  host: string;
  addresses: { address: string; family: number }[];
  method: string;
  headers: Record<string, string>;
  body: Uint8Array | undefined;
  signal: AbortSignal;
  maxBytes: number;
}

function exchange({ url, host, addresses, method, headers, body, signal, maxBytes }: Exchange): Promise<Response> {
  const secure = url.protocol === "https:";
  // Answers from the checked list, so there is no second resolution for a name to change between.
  // Node does not call this for an IP literal, which was checked as its own address.
  const lookup: LookupFunction = (_hostname, options, callback) => {
    process.nextTick(() => {
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };

  return new Promise<Response>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);

    const send = secure ? httpsRequest : httpRequest;
    const requestOptions = {
      protocol: url.protocol,
      hostname: host,
      port: url.port || (secure ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method,
      headers,
      lookup,
      // A new agent per request: no connection reuse, and no proxy from the environment.
      agent: secure ? new HttpsAgent({ keepAlive: false }) : new HttpAgent({ keepAlive: false }),
      ...(secure ? { servername: isIP(host) ? "" : host, rejectUnauthorized: true } : {}),
    };
    let req: ClientRequest;
    try {
      req = send(requestOptions);
    } catch {
      // Node validates the request here, and its error names the offending header.
      return reject(new GuardedFetchError("EUNSUPPORTEDREQUEST"));
    }

    const fail = (err: unknown): void => {
      signal.removeEventListener("abort", onAbort);
      req.destroy();
      reject(err);
    };
    const onAbort = (): void => fail(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });

    let answered = false;
    req.on("error", (err) => fail(transportError(err)));
    req.on("close", () => {
      if (!answered) fail(new GuardedFetchError("ECONNRESET"));
    });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      fail(new GuardedFetchError("EBADSTATUS"));
    });
    req.on("response", (res: IncomingMessage) => {
      answered = true;
      res.on("error", (err) => fail(transportError(err)));

      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) return fail(new GuardedFetchError("EREDIRECTREFUSED"));
      if (status < 200 || status > 599) return fail(new GuardedFetchError("EBADSTATUS"));

      const bodiless = method === "HEAD" || status === 204 || status === 205;
      const encoding = res.headers["content-encoding"]?.trim().toLowerCase();
      if (!bodiless && encoding && encoding !== "identity") return fail(new GuardedFetchError("ECONTENTENCODING"));
      if (!bodiless && Number(res.headers["content-length"]) > maxBytes) return fail(new GuardedFetchError("ERESPONSETOOLARGE"));

      const chunks: Buffer[] = [];
      let received = 0;
      res.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > maxBytes) return fail(new GuardedFetchError("ERESPONSETOOLARGE"));
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (!res.complete) return fail(new GuardedFetchError("ECONNRESET"));
        signal.removeEventListener("abort", onAbort);
        try {
          const responseHeaders = new Headers();
          for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) responseHeaders.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
          resolve(new Response(bodiless ? null : new Uint8Array(Buffer.concat(chunks)), { status, headers: responseHeaders }));
        } catch {
          reject(new GuardedFetchError("EREQUESTFAILED"));
        }
      });
      // Closed without `end`: the body was cut off. A no-op once the promise has settled.
      res.on("close", () => {
        if (!res.complete) fail(new GuardedFetchError("ECONNRESET"));
      });
    });

    try {
      req.end(body);
    } catch (err) {
      fail(transportError(err));
    }
  });
}

/**
 * Build a `FetchLike` that only reaches listed hosts. The response is read in full before it is
 * returned, so the deadline and the size cap cover the body too.
 *
 * Differences from `fetch`: a 3xx is an error rather than a followed (or returned) redirect,
 * whatever `init.redirect` says; there is no proxy support; and an encoded body is refused.
 */
export function createGuardedFetch(options: GuardedFetchOptions): FetchLike {
  const allowedHosts = (options.allowedHosts ?? []).map(unbracketed);
  const timeoutMs = lowered(options.timeoutMs, DEFAULT_TIMEOUT_MS, "timeoutMs");
  const maxBytes = lowered(options.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES, "maxResponseBytes");
  const resolveHost = options.resolveHost ?? systemResolve;

  return async (input, init) => {
    // One signal per call, aborted by the deadline or by the caller's. Every listener below sits on
    // it and goes away with it; the one on the caller's signal, which may outlive many calls, is
    // removed when this call ends. (An `AbortSignal.any` composite with a listener left on it is
    // kept alive, with everything the listener closes over, for as long as its sources are.)
    const call = new AbortController();
    const { signal } = call;
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const forward = (): void => call.abort(callerSignal?.reason);
    callerSignal?.addEventListener("abort", forward, { once: true });
    const timer = setTimeout(() => call.abort(new GuardedFetchError("ETIMEDOUT")), timeoutMs);
    try {
      if (callerSignal?.aborted) forward();
      signal.throwIfAborted();
      const aborted = new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      aborted.catch(() => undefined);
      const within = <T>(work: Promise<T>): Promise<T> => Promise.race([work, aborted]);

      // The URL is checked before a `Request` is built: that constructor's errors quote it.
      let url: URL;
      try {
        url = new URL(input instanceof Request ? input.url : String(input));
      } catch {
        throw new GuardedFetchError("EINVALIDURL");
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new GuardedFetchError("ESCHEMEREFUSED");
      if (url.username || url.password) throw new GuardedFetchError("EURLCREDENTIALS");

      const host = unbracketed(url.hostname);
      if (!allowedHosts.some((pattern) => hostMatchesPattern(host, pattern))) throw new GuardedFetchError("EHOSTNOTLISTED");
      const exactlyListed = allowedHosts.some((pattern) => !pattern.startsWith("*.") && hostMatchesPattern(host, pattern));

      let request: Request;
      let body: Uint8Array | undefined;
      try {
        request = new Request(input instanceof Request ? input : url.href, { ...init, signal: null });
        body = request.body ? new Uint8Array(await within(request.arrayBuffer())) : undefined;
      } catch {
        signal.throwIfAborted();
        throw new GuardedFetchError("EUNSUPPORTEDREQUEST");
      }

      let resolved: readonly string[];
      try {
        resolved = isIP(host) ? [host] : await within(resolveHost(host));
      } catch (err) {
        signal.throwIfAborted();
        throw transportError(err);
      }
      if (resolved.length === 0) throw new GuardedFetchError("ENOTFOUND");

      // One unacceptable answer refuses the host: no picking the good one out of a mixed set.
      const addresses = resolved.map((address) => {
        const kind = classifyAddress(address);
        if (kind === "refused" || (kind === "private" && !exactlyListed)) throw new GuardedFetchError("EADDRESSREFUSED");
        if (url.protocol === "http:" && kind !== "private") throw new GuardedFetchError("EPLAINTEXTREFUSED");
        return { address, family: isIP(address) };
      });

      const method = request.method.toUpperCase();
      const headers: Record<string, string> = {};
      for (const [name, value] of request.headers) {
        if (!OWNED_HEADERS.has(name)) headers[name] = value;
      }
      headers.accept ??= "*/*";
      headers.host = url.host;
      headers["accept-encoding"] = "identity";
      headers.connection = "close";
      if (body || method === "POST" || method === "PUT" || method === "PATCH") headers["content-length"] = String(body?.length ?? 0);

      return await exchange({ url, host, addresses, method, headers, body, signal, maxBytes });
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", forward);
    }
  };
}
