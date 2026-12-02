import { describe, it, expect, afterEach } from "vitest";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, type ChildProcess } from "node:child_process";
import { networkInterfaces } from "node:os";
import net, { type AddressInfo } from "node:net";
import {
  hostArgIndexes,
  isLoopbackAddress,
  listenFailureMessage,
  listeningLines,
  missingDirHostError,
  resolveHttpHost,
} from "../src/http-bind";

// Where `archstone serve --http` listens. The spawned servers bind loopback only, on `--port 0`,
// and the tests read the real port back from the startup log. Non-loopback behaviour is covered
// through the pure helpers, so no test opens a socket to the network.

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const tsx = resolve(root, "node_modules/.bin/tsx");
const cli = resolve(root, "packages/cli/src/index.ts");
const tourism = resolve(root, "examples/manifests/tourism");

const hasIpv6Loopback = Object.values(networkInterfaces()).some((list) => list?.some((i) => i.address === "::1"));

let child: ChildProcess | undefined;

afterEach(() => {
  child?.kill();
  child = undefined;
});

function spawnCli(args: string[], hostEnv?: string): ChildProcess {
  const { ARCHSTONE_HTTP_HOST: _inherited, ...env } = process.env;
  child = spawn(tsx, [cli, ...args], {
    cwd: root,
    env: {
      ...env,
      ARCHSTONE_HTTP_TOKEN: "probe",
      ...(hostEnv === undefined ? {} : { ARCHSTONE_HTTP_HOST: hostEnv }),
    },
  });
  return child;
}

interface Started {
  url: string;
  port: number;
  stderr: string;
}

function start(extra: string[] = [], hostEnv?: string): Promise<Started> {
  return startWith(["serve", "--http", tourism, "--port", "0", ...extra], hostEnv);
}

/** Resolves once the whole startup line is on stderr; rejects if the process exits first. */
function startWith(args: string[], hostEnv?: string): Promise<Started> {
  return new Promise((res, rej) => {
    const proc = spawnCli(args, hostEnv);
    let out = "";
    proc.stderr?.on("data", (d: Buffer) => {
      out += String(d);
      const m = /serving MCP over HTTP on (http:\/\/\S+:(\d+)\/) .*\n/.exec(out);
      if (m) res({ url: m[1]!, port: Number(m[2]), stderr: out });
    });
    proc.on("error", rej);
    // `close`, not `exit`: the error then carries all of stderr.
    proc.on("close", (code) => rej(new Error(`exited early (code ${code}): ${out}`)));
  });
}

function run(args: string[], hostEnv?: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((res, rej) => {
    const proc = spawnCli(args, hostEnv);
    let stderr = "";
    proc.stderr?.on("data", (d) => (stderr += String(d)));
    proc.on("error", rej);
    // `close`, not `exit`: stderr is fully drained by then.
    proc.on("close", (code) => res({ code, stderr }));
  });
}

function connects(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const s = net.connect(port, host, () => {
      s.destroy();
      done(true);
    });
    s.on("error", () => done(false));
  });
}

describe("resolveHttpHost", () => {
  const base = ["serve", "--http", "dir"];

  it("defaults to loopback", () => {
    expect(resolveHttpHost(base, undefined)).toEqual({ ok: true, host: "127.0.0.1" });
  });

  it("takes the env var, and lets the flag win over it", () => {
    expect(resolveHttpHost(base, "0.0.0.0")).toEqual({ ok: true, host: "0.0.0.0" });
    expect(resolveHttpHost([...base, "--host", "::1"], "0.0.0.0")).toEqual({ ok: true, host: "::1" });
  });

  it.each([
    ["[::1]", "::1"],
    ["  [::1]  ", "::1"],
    ["[ ::1 ]", "::1"],
    ["[::]", "::"],
    ["  127.0.0.1  ", "127.0.0.1"],
    [" localhost\t", "localhost"],
  ])("normalises %j from the flag and from the env var", (value, host) => {
    expect(resolveHttpHost([...base, "--host", value], undefined)).toEqual({ ok: true, host });
    expect(resolveHttpHost(base, value)).toEqual({ ok: true, host });
  });

  it.each(["[127.0.0.1]", "[localhost]", "[[::1]]", "[::1", "::1]"])("leaves the brackets of %j alone", (value) => {
    expect(resolveHttpHost([...base, "--host", value], undefined)).toEqual({ ok: true, host: value });
    expect(resolveHttpHost(base, value)).toEqual({ ok: true, host: value });
  });

  it.each(["[]", "[ ]", "  []  "])("refuses an env var holding no address (%j)", (value) => {
    expect(resolveHttpHost(base, value)).toMatchObject({ ok: false, error: expect.stringContaining("ARCHSTONE_HTTP_HOST") });
    // The flag wins, so the env var is not looked at.
    expect(resolveHttpHost([...base, "--host", "::1"], value)).toEqual({ ok: true, host: "::1" });
  });

  it("explains a missing manifest directory only when --host is involved", () => {
    expect(missingDirHostError(["serve", "--http"])).toBeUndefined();
    expect(missingDirHostError(["serve", "--http", "--host", "my-dir"])).toContain("--host took 'my-dir'");
    expect(missingDirHostError(["serve", "--http", "--host"])).toContain("--host needs an address");
    expect(missingDirHostError(["serve", "--http", "--host=x"])).toContain("--host=<addr> is not supported");
  });

  it.each(["", "   "])("treats a blank env var (%j) as unset", (value) => {
    expect(resolveHttpHost(base, value)).toEqual({ ok: true, host: "127.0.0.1" });
  });

  it.each([
    ["last argument", ["--host"]],
    ["empty", ["--host", ""]],
    ["whitespace", ["--host", "  "]],
    ["empty brackets", ["--host", "[]"]],
    ["blank brackets", ["--host", "[ ]"]],
    ["padded flag", ["--host", " --token"]],
    ["followed by another flag", ["--host", "--token", "x"]],
    ["repeated", ["--host", "127.0.0.1", "--host", "0.0.0.0"]],
    ["= form", ["--host=0.0.0.0"]],
    ["= form, empty", ["--host="]],
    ["= form beside a valid flag", ["--host", "127.0.0.1", "--host=0.0.0.0"]],
  ])("refuses --host: %s, even with an env var to fall back on", (_name, extra) => {
    expect(resolveHttpHost([...base, ...extra], "0.0.0.0").ok).toBe(false);
  });

  it("consumes every --host and its value", () => {
    expect(hostArgIndexes(["--host", "a", "serve", "--host=b", "--host", "c"])).toEqual([0, 1, 3, 4, 5]);
  });
});

describe("what is logged about the bound address", () => {
  it.each(["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"])("%s is loopback: no warning", (address) => {
    expect(isLoopbackAddress(address)).toBe(true);
    expect(listeningLines(address, 8787)).toHaveLength(1);
  });

  it.each(["0.0.0.0", "::", "192.0.2.10", "2001:db8::1", "::ffff:192.0.2.10"])("%s warns once about plain HTTP", (address) => {
    const lines = listeningLines(address, 8787);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/warning.*plain HTTP.*TLS/);
  });

  it("brackets IPv6", () => {
    expect(listeningLines("::1", 8787)[0]).toContain("http://[::1]:8787/");
    expect(listeningLines("127.0.0.1", 8787)[0]).toContain("http://127.0.0.1:8787/");
  });

  it.each([
    ["EADDRINUSE", /already in use/],
    ["EADDRNOTAVAIL", /does not belong to this machine/],
    ["ENOTFOUND", /could not be resolved/],
    ["EAI_AGAIN", /could not be resolved/],
    ["EACCES", /permission denied/],
  ])("explains %s in one line", (code, reason) => {
    const line = listenFailureMessage(Object.assign(new Error("raw"), { code }), "192.0.2.10", 8787);
    expect(line).toMatch(reason);
    expect(line).toContain("cannot listen on 192.0.2.10:8787");
    expect(line).not.toContain("\n");
  });
});

describe("archstone serve --http — listen address", () => {
  it("listens on 127.0.0.1 by default, and not on the IPv6 side", async () => {
    const server = await start();
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/`);
    expect(server.port).toBeGreaterThan(0);
    expect(server.stderr).not.toMatch(/warning —/);
    expect((await fetch(server.url)).status).toBe(401);
    // A dual-stack "every interface" bind would accept this.
    expect(await connects("::1", server.port)).toBe(false);
  }, 20000);

  it("keeps the default when ARCHSTONE_HTTP_HOST is empty", async () => {
    const server = await start([], "");
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/`);
  }, 20000);

  it.skipIf(!hasIpv6Loopback)("--host ::1 binds it and logs it bracketed", async () => {
    const server = await start(["--host", "::1"]);
    expect(server.url).toBe(`http://[::1]:${server.port}/`);
    expect((await fetch(server.url)).status).toBe(401);
    expect(await connects("127.0.0.1", server.port)).toBe(false);
  }, 20000);

  it.skipIf(!hasIpv6Loopback)("ARCHSTONE_HTTP_HOST is honoured", async () => {
    const server = await start([], "::1");
    expect(server.url).toBe(`http://[::1]:${server.port}/`);
  }, 20000);

  it.skipIf(!hasIpv6Loopback)("accepts a bracketed, space-padded IPv6 literal from the flag", async () => {
    const server = await start(["--host", " [::1] "]);
    expect(server.url).toBe(`http://[::1]:${server.port}/`);
  }, 20000);

  it.skipIf(!hasIpv6Loopback)("accepts a bracketed, space-padded IPv6 literal from the env var", async () => {
    const server = await start([], " [::1] ");
    expect(server.url).toBe(`http://[::1]:${server.port}/`);
  }, 20000);

  it("refuses to start on an env var holding no address", async () => {
    const { code, stderr } = await run(["serve", "--http", tourism, "--port", "0"], "[]");
    expect(code).toBe(1);
    expect(stderr).toMatch(/^archstone serve --http: ARCHSTONE_HTTP_HOST/);
    expect(stderr).not.toContain("serving MCP over HTTP");
  }, 20000);

  it("says --host took the directory when the address is forgotten", async () => {
    const { code, stderr } = await run(["serve", "--http", "--host", tourism, "--port", "0"]);
    expect(code).toBe(1);
    expect(stderr).toMatch(/^archstone serve --http: --host took /);
    expect(stderr).toContain(tourism);
    expect(stderr).toContain("no manifest directory");
  }, 20000);

  it("--host wins over ARCHSTONE_HTTP_HOST", async () => {
    const server = await start(["--host", "127.0.0.1"], "::1");
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/`);
  }, 20000);

  it("--host before the manifest directory is not read as the directory", async () => {
    const server = await startWith(["serve", "--http", "--host", "127.0.0.1", tourism, "--port", "0"]);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/`);
  }, 20000);

  it.each([
    ["last argument", ["--host"]],
    ["empty", ["--host", ""]],
    ["empty brackets", ["--host", "[]"]],
    ["blank brackets", ["--host", "[ ]"]],
    ["followed by another flag", ["--host", "--token", "x"]],
    ["repeated", ["--host", "127.0.0.1", "--host", "127.0.0.1"]],
    ["= form", ["--host=127.0.0.1"]],
  ])("refuses to start: --host %s", async (_name, extra) => {
    const { code, stderr } = await run(["serve", "--http", tourism, "--port", "0", ...extra]);
    expect(code).toBe(1);
    expect(stderr).toMatch(/^archstone serve --http: --host/);
    expect(stderr).not.toContain("serving MCP over HTTP");
  }, 20000);
});

describe("archstone serve --http — bind failure", () => {
  const expectOneCleanLine = (stderr: string): void => {
    expect(stderr).toMatch(/cannot listen on /);
    expect(stderr).not.toMatch(/\n\s+at |Unhandled 'error' event/);
  };

  it("reports a port already in use and exits 1", async () => {
    const blocker = net.createServer();
    await new Promise<void>((res) => blocker.listen(0, "127.0.0.1", res));
    const { port } = blocker.address() as AddressInfo;
    try {
      const { code, stderr } = await run(["serve", "--http", tourism, "--port", String(port)]);
      expect(code).toBe(1);
      expectOneCleanLine(stderr);
      expect(stderr).toContain("EADDRINUSE");
    } finally {
      blocker.close();
    }
  }, 20000);

  it("reports a host that does not resolve and exits 1", async () => {
    // `.invalid` is reserved (RFC 2606) and never resolves.
    const { code, stderr } = await run(["serve", "--http", tourism, "--port", "0", "--host", "no-such-host.invalid"]);
    expect(code).toBe(1);
    expectOneCleanLine(stderr);
    expect(stderr).toContain("could not be resolved");
  }, 30000);

  it("reports an unusable port and exits 1", async () => {
    const { code, stderr } = await run(["serve", "--http", tourism, "--port", "70000"]);
    expect(code).toBe(1);
    expectOneCleanLine(stderr);
  }, 20000);
});
