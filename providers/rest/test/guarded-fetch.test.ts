import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createServer, globalAgent, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { getEventListeners } from "node:events";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { IRDecisionGate, IRTool } from "@archstone/compiler";
import { askApproval, invokeRest } from "../src/index";
import { createGuardedFetch, type GuardedFetchOptions } from "../src/guarded-fetch";

// Everything here stays on loopback: names are resolved by an injected resolver, and an address
// that must be refused is refused before a socket is opened.

interface Hit {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
  port: number | undefined;
}
let hits: Hit[] = [];
let server: Server;
let port = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const path = req.url ?? "";
      hits.push({ method: req.method ?? "", path, headers: req.headers, body: Buffer.concat(chunks).toString(), port: req.socket.remotePort });
      if (path === "/redirect") return void res.writeHead(302, { location: "/target" }).end();
      if (path === "/not-modified") return void res.writeHead(304).end();
      if (path === "/silent") return;
      if (path === "/stall") return void res.writeHead(200).write("partial");
      if (path === "/declared-big") return void res.writeHead(200, { "content-length": "101" }).end("x".repeat(101));
      if (path === "/chunked-big") {
        res.writeHead(200);
        res.write("x".repeat(60));
        return void res.end("x".repeat(41));
      }
      if (path === "/exact") return void res.end("x".repeat(100));
      if (path === "/gzip") return void res.writeHead(200, { "content-encoding": "gzip" }).end("zzzz");
      if (path === "/truncated") {
        res.writeHead(200, { "content-length": "50" });
        res.write("short");
        return void setTimeout(() => res.socket?.destroy(), 10);
      }
      if (path === "/empty") return void res.writeHead(204).end();
      if (path === "/missing") return void res.writeHead(404).end("nope");
      res.writeHead(200, { "content-type": "application/json", "x-extra": "1" }).end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  hits = [];
});

const local = (path: string) => `http://127.0.0.1:${port}${path}`;
const named = (host: string, path = "/") => `http://${host}:${port}${path}`;

function guarded(over: Partial<GuardedFetchOptions> = {}) {
  return createGuardedFetch({ allowedHosts: ["127.0.0.1"], ...over });
}
const resolvesTo = (...addresses: string[]) => vi.fn(async (_host: string) => addresses);

/** The code of the error a request fails with — and that its message names nothing of the request. */
async function codeOf(work: Promise<unknown>): Promise<string> {
  const err = await work.then(
    () => {
      throw new Error("expected the request to fail");
    },
    (e: unknown) => e as Error & { code?: string },
  );
  expect(err.message).toMatch(/^guarded fetch: [^0-9/]*$/);
  expect(err.cause).toBeUndefined();
  return err.code ?? err.name;
}

describe("guarded fetch — a permitted request", () => {
  it("returns a Response carrying status, headers and body", async () => {
    const res = await guarded()(local("/ok?a=1"));
    expect([res.ok, res.status, res.headers.get("x-extra"), res.type]).toEqual([true, 200, "1", "default"]);
    expect(await res.json()).toEqual({ ok: true });
    expect(hits[0]!.path).toBe("/ok?a=1");
    expect(hits[0]!.headers["accept-encoding"]).toBe("identity");
  });

  it("exposes the body as a stream too", async () => {
    const res = await guarded()(local("/ok"));
    expect(res.body).not.toBeNull();
    expect(new TextDecoder().decode(await res.arrayBuffer())).toBe('{"ok":true}');
  });

  it("returns a non-2xx status as a response", async () => {
    const res = await guarded()(local("/missing"));
    expect([res.ok, res.status, await res.text()]).toEqual([false, 404, "nope"]);
  });

  it("handles 204 and HEAD", async () => {
    expect((await guarded()(local("/empty"))).status).toBe(204);
    expect(await (await guarded()(local("/declared-big"), { method: "HEAD" })).text()).toBe("");
  });

  it("sends a POST body with its length", async () => {
    await guarded()(local("/ok"), { method: "POST", headers: { "content-type": "application/json" }, body: '{"q":"é"}' });
    expect(hits[0]).toMatchObject({ method: "POST", body: '{"q":"é"}' });
    expect(hits[0]!.headers["content-length"]).toBe("10");
  });

  it("connects to the address the resolver gave, keeping the name in Host and ignoring a supplied one", async () => {
    const resolveHost = resolvesTo("127.0.0.1");
    const res = await guarded({ allowedHosts: ["backend.test"], resolveHost })(named("backend.test"), { headers: { host: "other.internal" } });
    expect(res.status).toBe(200);
    expect(hits[0]!.headers.host).toBe(`backend.test:${port}`);
    expect(resolveHost).toHaveBeenCalledTimes(1);
  });

  it("matches the list without regard to case", async () => {
    const fetchIt = guarded({ allowedHosts: ["Backend.Test"], resolveHost: resolvesTo("127.0.0.1") });
    expect((await fetchIt(named("BACKEND.test"))).status).toBe(200);
  });

  it("uses a new connection for every request", async () => {
    const fetchIt = guarded();
    await fetchIt(local("/ok"));
    await fetchIt(local("/ok"));
    expect(hits[0]!.port).not.toBe(hits[1]!.port);
    expect(hits.map((h) => h.headers.connection)).toEqual(["close", "close"]);
  });

  it("does not go through the shared global agent, where pooling and an environment proxy would apply", async () => {
    const shared = vi.spyOn(globalAgent, "addRequest" as never);
    try {
      expect((await guarded()(local("/ok"))).status).toBe(200);
      expect(shared).not.toHaveBeenCalled();
    } finally {
      shared.mockRestore();
    }
  });

  it("works with the system resolver for an exactly listed name", async () => {
    const dual = createServer((_req, res) => res.end("ok"));
    await new Promise<void>((r) => dual.listen(0, "127.0.0.1", r));
    try {
      const res = await createGuardedFetch({ allowedHosts: ["localhost"] })(`http://localhost:${(dual.address() as AddressInfo).port}/`);
      expect(await res.text()).toBe("ok");
    } finally {
      dual.close();
    }
  });
});

describe("guarded fetch — the host list", () => {
  it("sends nothing, and resolves nothing, for an unlisted host", async () => {
    const resolveHost = resolvesTo("127.0.0.1");
    expect(await codeOf(guarded({ allowedHosts: ["backend.test"], resolveHost })(named("evil.test")))).toBe("EHOSTNOTLISTED");
    expect(await codeOf(guarded({ allowedHosts: ["backend.test"], resolveHost })(local("/")))).toBe("EHOSTNOTLISTED");
    expect(resolveHost).not.toHaveBeenCalled();
    expect(hits).toEqual([]);
  });

  it("sends nothing with an empty list", async () => {
    expect(await codeOf(createGuardedFetch({ allowedHosts: [] })(local("/")))).toBe("EHOSTNOTLISTED");
    expect(hits).toEqual([]);
  });

  it("does not treat a trailing dot, a suffix lookalike or the bare apex as listed", async () => {
    const fetchIt = guarded({ allowedHosts: ["backend.test", "*.zone.test"], resolveHost: resolvesTo("127.0.0.1") });
    for (const host of ["backend.test.", "zone.test", "evilzone.test", "a.zone.test.", "backend.test.evil.test"]) {
      expect(await codeOf(fetchIt(named(host)))).toBe("EHOSTNOTLISTED");
    }
    expect(hits).toEqual([]);
  });

  it("matches an IPv6 literal listed with or without brackets", async () => {
    // Nothing needs to listen on ::1: passing the checks is what is asserted.
    for (const entry of ["::1", "[::1]"]) {
      const code = await codeOf(guarded({ allowedHosts: [entry] })("http://[::1]:1/"));
      expect(code).not.toMatch(/EHOSTNOTLISTED|EADDRESSREFUSED|EPLAINTEXTREFUSED/);
    }
  });
});

describe("guarded fetch — addresses", () => {
  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://[fd00:ec2::254]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[fe80::1]/",
    "http://0.0.0.0/",
    "http://224.0.0.1/",
  ])("refuses %s even when it is listed exactly", async (url) => {
    const entry = new URL(url).hostname;
    expect(await codeOf(guarded({ allowedHosts: [entry] })(url))).toBe("EADDRESSREFUSED");
  });

  it("refuses a listed name that resolves to a metadata address, over http and https", async () => {
    const fetchIt = guarded({ allowedHosts: ["backend.test"], resolveHost: resolvesTo("169.254.169.254") });
    expect(await codeOf(fetchIt("http://backend.test/"))).toBe("EADDRESSREFUSED");
    expect(await codeOf(fetchIt("https://backend.test/"))).toBe("EADDRESSREFUSED");
  });

  it("does not give a private address to a wildcard entry", async () => {
    const fetchIt = guarded({ allowedHosts: ["*.zone.test"], resolveHost: resolvesTo("127.0.0.1") });
    expect(await codeOf(fetchIt(named("a.zone.test")))).toBe("EADDRESSREFUSED");
    expect(hits).toEqual([]);
  });

  it("does not let a wildcard that happens to match an IP literal grant it", async () => {
    expect(await codeOf(guarded({ allowedHosts: ["*.0.0.1"] })(local("/")))).toBe("EADDRESSREFUSED");
    expect(hits).toEqual([]);
  });

  it("gives it to the same name once it is also listed exactly", async () => {
    const fetchIt = guarded({ allowedHosts: ["*.zone.test", "a.zone.test"], resolveHost: resolvesTo("127.0.0.1") });
    expect((await fetchIt(named("a.zone.test"))).status).toBe(200);
  });

  it("refuses the whole answer when one of the addresses is not allowed", async () => {
    const fetchIt = guarded({ allowedHosts: ["backend.test"], resolveHost: resolvesTo("127.0.0.1", "169.254.169.254") });
    expect(await codeOf(fetchIt(named("backend.test")))).toBe("EADDRESSREFUSED");
    expect(hits).toEqual([]);
  });

  it("resolves once per request, so a rebinding resolver cannot swap the address under the check", async () => {
    // First answer allowed, every later one not: a second lookup at connect time would show.
    const resolveHost = vi.fn(async () => (resolveHost.mock.calls.length === 1 ? ["127.0.0.1"] : ["169.254.169.254"]));
    const fetchIt = guarded({ allowedHosts: ["rebind.test"], resolveHost });
    expect((await fetchIt(named("rebind.test"))).status).toBe(200);
    expect(resolveHost).toHaveBeenCalledTimes(1);
    expect(await codeOf(fetchIt(named("rebind.test")))).toBe("EADDRESSREFUSED");
    expect(hits).toHaveLength(1);
  });

  it("refuses plain http to a public address", async () => {
    const fetchIt = guarded({ allowedHosts: ["public.test"], resolveHost: resolvesTo("93.184.216.34") });
    expect(await codeOf(fetchIt("http://public.test/"))).toBe("EPLAINTEXTREFUSED");
    expect(await codeOf(guarded({ allowedHosts: ["8.8.8.8"] })("http://8.8.8.8/"))).toBe("EPLAINTEXTREFUSED");
  });
});

describe("guarded fetch — the URL", () => {
  it.each(["file:///etc/passwd", "ftp://127.0.0.1/", "data:text/plain,hi", "ws://127.0.0.1/"])("refuses %s", async (url) => {
    expect(await codeOf(guarded()(url))).toBe("ESCHEMEREFUSED");
  });

  it("refuses credentials in the URL, and a URL that does not parse", async () => {
    expect(await codeOf(guarded()(`http://user:s3cret@127.0.0.1:${port}/`))).toBe("EURLCREDENTIALS");
    expect(await codeOf(guarded()("http://"))).toBe("EINVALIDURL");
    expect(hits).toEqual([]);
  });

  it("refuses a method fetch forbids", async () => {
    expect(await codeOf(guarded()(local("/"), { method: "TRACE" }))).toBe("EUNSUPPORTEDREQUEST");
    expect(hits).toEqual([]);
  });
});

describe("guarded fetch — redirects, time and size", () => {
  it("never follows or returns a redirect, even when asked for manual", async () => {
    for (const redirect of [undefined, "follow", "manual"] as const) {
      expect(await codeOf(guarded()(local("/redirect"), { redirect }))).toBe("EREDIRECTREFUSED");
    }
    expect(await codeOf(guarded()(local("/not-modified")))).toBe("EREDIRECTREFUSED");
    expect(hits.map((h) => h.path)).not.toContain("/target");
  });

  it.each(["/silent", "/stall"])("times out when the server goes quiet (%s)", async (path) => {
    expect(await codeOf(guarded({ timeoutMs: 150 })(local(path)))).toBe("ETIMEDOUT");
  });

  it("counts name resolution against the deadline", async () => {
    const fetchIt = guarded({ allowedHosts: ["backend.test"], timeoutMs: 50, resolveHost: () => new Promise<string[]>(() => undefined) });
    expect(await codeOf(fetchIt(named("backend.test")))).toBe("ETIMEDOUT");
    expect(hits).toEqual([]);
  });

  it("honours the caller's own abort signal", async () => {
    await expect(guarded()(local("/silent"), { signal: AbortSignal.timeout(50) })).rejects.toMatchObject({ name: "TimeoutError" });
    await expect(guarded()(local("/ok"), { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
  });

  it.each(["/declared-big", "/chunked-big"])("refuses a body over the cap (%s)", async (path) => {
    expect(await codeOf(guarded({ maxResponseBytes: 100 })(local(path)))).toBe("ERESPONSETOOLARGE");
  });

  it("accepts a body exactly at the cap", async () => {
    expect((await (await guarded({ maxResponseBytes: 100 })(local("/exact"))).text()).length).toBe(100);
  });

  it("applies the 5 MiB cap when none is given", async () => {
    const big = createServer((_req, res) => res.end(Buffer.alloc(5 * 1024 * 1024 + 1)));
    await new Promise<void>((r) => big.listen(0, "127.0.0.1", r));
    try {
      expect(await codeOf(guarded()(`http://127.0.0.1:${(big.address() as AddressInfo).port}/`))).toBe("ERESPONSETOOLARGE");
    } finally {
      big.closeAllConnections();
      big.close();
    }
  });

  it("refuses an encoded body and a truncated one", async () => {
    expect(await codeOf(guarded()(local("/gzip")))).toBe("ECONTENTENCODING");
    expect(await codeOf(guarded()(local("/truncated")))).toBe("ECONNRESET");
  });

  it("lets the limits be lowered and never raised", () => {
    for (const bad of [{ timeoutMs: 30_001 }, { timeoutMs: 0 }, { timeoutMs: Number.NaN }, { maxResponseBytes: 5 * 1024 * 1024 + 1 }, { maxResponseBytes: -1 }]) {
      expect(() => guarded(bad)).toThrow(RangeError);
    }
  });

  it("keeps a transport error's code and drops its message", async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const dead = (closed.address() as AddressInfo).port;
    await new Promise((r) => closed.close(r));
    expect(await codeOf(guarded()(`http://127.0.0.1:${dead}/`))).toBe("ECONNREFUSED");
    const failing = guarded({
      allowedHosts: ["gone.test"],
      resolveHost: async () => {
        throw Object.assign(new Error("getaddrinfo ENOTFOUND gone.test"), { code: "ENOTFOUND" });
      },
    });
    expect(await codeOf(failing("https://gone.test/"))).toBe("ENOTFOUND");
  });
});

describe("guarded fetch — TLS", () => {
  it("asks for the name over SNI and verifies the certificate, even for a private, exactly listed host", async () => {
    const dir = mkdtempSync(join(tmpdir(), "guarded-tls-"));
    try {
      execFileSync(
        "openssl",
        ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=backend.test", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")],
        { stdio: "ignore" },
      );
      let requests = 0;
      const names: string[] = [];
      const tls = createTlsServer(
        {
          key: readFileSync(join(dir, "key.pem")),
          cert: readFileSync(join(dir, "cert.pem")),
          SNICallback: (servername, done) => {
            names.push(servername);
            done(null);
          },
        },
        (_req, res) => {
          requests += 1;
          res.end("ok");
        },
      );
      await new Promise<void>((r) => tls.listen(0, "127.0.0.1", r));
      try {
        const fetchIt = guarded({ allowedHosts: ["backend.test"], resolveHost: resolvesTo("127.0.0.1") });
        expect(await codeOf(fetchIt(`https://backend.test:${(tls.address() as AddressInfo).port}/`))).toBe("ECERTREFUSED");
        expect(names).toEqual(["backend.test"]);
        expect(requests).toBe(0);
      } finally {
        tls.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("guarded fetch as InvokeOptions.fetchImpl", () => {
  const tool: IRTool = {
    id: "demo.read",
    description: "d",
    input: [],
    output: [],
    connector: { type: "rest", rest: { baseUrl: "${API_URL}", method: "GET", path: "/ok", headers: { authorization: "Bearer ${API_KEY}" } } },
  } as unknown as IRTool; // only the fields invokeRest reads

  const env = (url: string) => ({ API_URL: url, API_KEY: "canary-secret" });

  it("serves an ordinary invocation", async () => {
    const result = await invokeRest(tool, {}, { env: env(local("")), fetchImpl: guarded() });
    expect(result).toMatchObject({ ok: true, status: 200, data: { ok: true } });
    expect(hits[0]!.headers.authorization).toBe("Bearer canary-secret");
  });

  it.each([
    ["EHOSTNOTLISTED", "http://secret-host.internal:8080", { allowedHosts: [] as string[] }],
    ["EADDRESSREFUSED", "http://secret-host.internal:8080", { allowedHosts: ["secret-host.internal"], resolveHost: async () => ["169.254.169.254"] }],
  ])("reports %s, naming no host or address in the result or on stderr", async (code, url, options) => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const result = await invokeRest(tool, {}, { env: env(url), fetchImpl: createGuardedFetch(options) });
      expect(result).toEqual({ ok: false, status: 0, error: `request failed (${code})` });
      const line = stderr.mock.calls.flat().join(" ");
      expect(line).toContain(code);
      expect(line).not.toMatch(/secret-host|169\.254|8080|canary/);
    } finally {
      stderr.mockRestore();
    }
  });

  it("keeps the code on the approval ask as well", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const gate = {
        ask: { baseUrl: "${API_URL}", path: "/ask", headers: { authorization: "Bearer ${API_KEY}" } },
      } as unknown as IRDecisionGate; // only the fields askApproval reads
      const request = { capabilityId: "demo.read" } as unknown as Parameters<typeof askApproval>[1];
      const answer = await askApproval(gate, request, { env: env("https://secret-host.internal"), fetchImpl: createGuardedFetch({ allowedHosts: [] }) });
      expect(answer).toMatchObject({ ok: false, detail: "request failed (EHOSTNOTLISTED)" });
    } finally {
      stderr.mockRestore();
    }
  });
});

describe("guarded fetch — a caller signal that outlives many calls", () => {
  it("keeps no request body after a call has finished", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const retained = async () => {
      for (let i = 0; i < 5; i++) {
        gc();
        await new Promise((r) => setTimeout(r, 10));
      }
      return process.memoryUsage().arrayBuffers;
    };

    const caller = new AbortController();
    const fetchImpl = guarded();
    const before = await retained();
    // 50 bodies of 200 kB: 10 MB if every one is kept.
    for (let i = 0; i < 50; i++) await (await fetchImpl(local("/ok"), { method: "POST", body: "x".repeat(200_000), signal: caller.signal })).text();
    hits = [];
    expect((await retained()) - before).toBeLessThan(3_000_000);
  });

  it("leaves no listener on it, whether the call succeeds or fails", async () => {
    const caller = new AbortController();
    await guarded()(local("/ok"), { signal: caller.signal });
    await codeOf(guarded()(local("/redirect"), { signal: caller.signal }));
    await codeOf(guarded()(named("not-listed.test"), { signal: caller.signal }));
    expect(getEventListeners(caller.signal, "abort")).toHaveLength(0);
  });

  it("still ends a call in flight with the caller's own reason, also for a Request input", async () => {
    for (const asRequest of [false, true]) {
      const caller = new AbortController();
      const reason = new Error("stop");
      const work = asRequest
        ? guarded()(new Request(local("/silent"), { signal: caller.signal }))
        : guarded()(local("/silent"), { signal: caller.signal });
      setTimeout(() => caller.abort(reason), 20);
      await expect(work).rejects.toBe(reason);
    }
  });
});

describe("guarded fetch — a request Node cannot send", () => {
  it.each(["\x01", "\x0b", "\x1b", "\x7f"])("reports a header value holding %j without naming the header", async (ch) => {
    const work = guarded()(local("/ok"), { headers: { "x-secret-name": `secret${ch}value` } });
    const err = (await work.catch((e: unknown) => e)) as Error & { code?: string };
    expect(err.message).not.toMatch(/secret/i);
    expect([err.name, err.code]).toEqual(["GuardedFetchError", "EUNSUPPORTEDREQUEST"]);
    expect(await codeOf(guarded()(local("/ok"), { headers: { "x-a": ch + "a" } }))).toBe("EUNSUPPORTEDREQUEST");
    expect(hits).toHaveLength(0);
  });
});

// Pins what the README says about the form of a list entry.
describe("guarded fetch — the form of an allow-list entry", () => {
  it.each([
    ["0:0:0:0:0:0:0:1", "http://[::1]/"],
    ["b\u00fccher.example", "https://b\u00fccher.example/"],
  ])("does not match %s written other than as the URL parser writes it", async (entry, url) => {
    const resolveHost = resolvesTo("127.0.0.1");
    expect(await codeOf(createGuardedFetch({ allowedHosts: [entry], resolveHost })(url))).toBe("EHOSTNOTLISTED");
    expect(resolveHost).not.toHaveBeenCalled();
  });

  it("matches the punycode form of an IDN host", async () => {
    const fetchImpl = createGuardedFetch({ allowedHosts: ["xn--bcher-kva.example"], resolveHost: resolvesTo("127.0.0.1") });
    expect((await fetchImpl(`http://b\u00fccher.example:${port}/ok`)).status).toBe(200);
  });
});
