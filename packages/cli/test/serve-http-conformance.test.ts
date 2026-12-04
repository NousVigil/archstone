import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";

// `archstone serve --http` answers every request, over a real socket, and the answer to a call
// carries what the backend returned. The full matrix is runtime/test/http-conformance.test.ts.

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const tsx = resolve(root, "node_modules/.bin/tsx");
const cli = resolve(root, "packages/cli/src/index.ts");
const tourism = resolve(root, "examples/manifests/tourism");

let child: ChildProcess | undefined;
let base = "";
let backendCalls = 0;
const backend = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    backendCalls++;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ stays: [{ name: "Hotel", location: "Nice", pricePerNight: 90 }], totalMatches: 1 }));
  });
});

beforeAll(async () => {
  await new Promise<void>((ready) => backend.listen(0, "127.0.0.1", ready));
  const env = {
    ...process.env,
    ARCHSTONE_HTTP_TOKEN: "t",
    STAYS_API_URL: `http://127.0.0.1:${(backend.address() as AddressInfo).port}`,
  };
  const spawned = spawn(tsx, [cli, "serve", "--http", tourism, "--port", "0"], { cwd: root, env });
  child = spawned;
  base = await new Promise<string>((ready, failed) => {
    let out = "";
    spawned.stderr.on("data", (chunk: Buffer) => {
      out += String(chunk);
      const port = /http:\/\/[^\s/]+:(\d+)/.exec(out)?.[1];
      if (port) ready(`http://127.0.0.1:${port}/`);
    });
    spawned.on("exit", (code) => failed(new Error(`archstone serve --http exited early (code ${code}): ${out}`)));
  });
}, 20000);

afterAll(() => {
  child?.kill();
  backend.closeAllConnections();
  backend.close();
});

/** The timeout makes a request that is not answered a failure rather than a stuck suite. */
async function send(method: string, body?: unknown) {
  const res = await fetch(base, {
    method,
    headers: { authorization: "Bearer t", "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  return { status: res.status, text: await res.text() };
}

const search = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: {
    name: "tourism_search",
    arguments: { destination: "Nice", dates: { from: "2027-05-12", to: "2027-05-15" }, travelers: { adults: 2 } },
  },
};

const MIXED_NOTIFICATIONS = [
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: 1, progress: 1 } },
  { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
];

describe("archstone serve --http — every request is answered", () => {
  it("reports the result of every call it runs", async () => {
    const before = backendCalls;
    const res = await send("POST", [search, ...MIXED_NOTIFICATIONS]);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toMatchObject({ id: 1, result: { structuredContent: { totalMatches: 1 } } });
    expect(backendCalls - before).toBe(1);
  }, 10000);

  it("serves POST and DELETE only", async () => {
    expect((await send("GET")).status).toBe(405);
  }, 10000);
});
