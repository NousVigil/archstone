// Where `archstone serve --http` listens, and what it says about it. Pure, so every branch can be
// tested without opening a socket.

import { isIPv6 } from "node:net";

/** Loopback unless the operator says otherwise: the server speaks plain HTTP, so reaching it from
 *  another machine is something to ask for. */
export const DEFAULT_HTTP_HOST = "127.0.0.1";

export type HttpHost = { ok: true; host: string } | { ok: false; error: string };

const USAGE_HINT = "use --host <addr>, e.g. --host 127.0.0.1 or --host 0.0.0.0";

const isHostEquals = (arg: string): boolean => arg.startsWith("--host=");

/** Trims, and takes one pair of brackets off an IPv6 literal (`[::1]`, as in a URL), which
 *  `server.listen` does not accept. Brackets around anything else stay, apart from an empty pair,
 *  which holds no address and normalises to "". */
function normalizeHost(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return trimmed;
  const inner = trimmed.slice(1, -1).trim();
  return inner === "" || isIPv6(inner) ? inner : trimmed;
}

/** The argv positions `--host` and its value occupy, for EVERY occurrence, so that neither is ever
 *  read as a verb or a manifest directory. */
export function hostArgIndexes(argv: string[]): number[] {
  return argv.flatMap((arg, i) => (arg === "--host" ? [i, i + 1] : isHostEquals(arg) ? [i] : []));
}

/**
 * `--host` wins over `ARCHSTONE_HTTP_HOST`, which wins over the loopback default.
 *
 * A `--host` that carries no usable address is an error and never a fallback, because Node's
 * `server.listen` reads an empty or absent host as "every interface". For the same reason an empty
 * or blank env var counts as unset; one that is set but holds no address (`[]`) is an error. Both
 * sources are checked for emptiness after normalisation, so the returned host is never empty.
 */
export function resolveHttpHost(argv: string[], envValue: string | undefined): HttpHost {
  if (argv.some(isHostEquals)) return { ok: false, error: `--host=<addr> is not supported — ${USAGE_HINT}` };

  const first = argv.indexOf("--host");
  if (first !== -1) {
    if (argv.indexOf("--host", first + 1) !== -1) return { ok: false, error: "--host was given more than once" };
    const host = normalizeHost(argv[first + 1] ?? "");
    if (host === "" || host.startsWith("-")) return { ok: false, error: `--host needs an address — ${USAGE_HINT}` };
    return { ok: true, host };
  }

  if (envValue === undefined || envValue.trim() === "") return { ok: true, host: DEFAULT_HTTP_HOST };
  const host = normalizeHost(envValue);
  if (host === "") return { ok: false, error: "ARCHSTONE_HTTP_HOST holds no address — set one, or unset it" };
  return { ok: true, host };
}

/** For a command line that has no manifest directory left: what `--host` had to do with it, or
 *  `undefined` when `--host` was not used. The usual cause is a forgotten address, which makes the
 *  directory the value of `--host`. */
export function missingDirHostError(argv: string[]): string | undefined {
  if (hostArgIndexes(argv).length === 0) return undefined;
  const resolved = resolveHttpHost(argv, undefined);
  if (!resolved.ok) return resolved.error;
  const value = argv[argv.indexOf("--host") + 1];
  return `--host took '${value}' as the listen address, which leaves no manifest directory — give both: --host <addr> <manifest-dir>`;
}

/** Takes a bound address as `server.address()` reports it (already resolved and normalised). */
export function isLoopbackAddress(address: string): boolean {
  return address === "::1" || /^(::ffff:)?127\./i.test(address);
}

/** `host:port`, with an IPv6 address in brackets. */
export function formatHostPort(host: string, port: number): string {
  return `${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** What is logged once the server is listening. */
export function listeningLines(address: string, port: number): string[] {
  const lines = [`archstone: serving MCP over HTTP on http://${formatHostPort(address, port)}/ (bearer-token gated)`];
  if (!isLoopbackAddress(address)) {
    lines.push(
      `archstone: warning — ${address} is not a loopback address, and this server speaks plain HTTP. ` +
        "Terminate TLS in front of it (reverse proxy or ingress).",
    );
  }
  return lines;
}

/** One line for a bind that failed, in place of Node's stack trace. */
export function listenFailureMessage(err: unknown, host: string, port: number): string {
  const { code, message } = err as NodeJS.ErrnoException;
  const reason =
    code === "EADDRINUSE"
      ? "the port is already in use; stop the other process or pass --port <n>"
      : code === "EADDRNOTAVAIL"
        ? "that address does not belong to this machine"
        : code === "ENOTFOUND" || code === "EAI_AGAIN"
          ? "the host name could not be resolved"
          : code === "EACCES"
            ? "permission denied"
            : message;
  return `archstone serve --http: cannot listen on ${formatHostPort(host, port)} — ${reason}${code ? ` (${code})` : ""}`;
}
