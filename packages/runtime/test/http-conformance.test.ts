import { describe, it, expect } from "vitest";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_BATCH_SIZE } from "@modelcontextprotocol/sdk/server/requestBody.js";
import type { FetchLike } from "@archstone/provider-rest";
import { buildRegistry } from "../src/registry";
import { createHttpHandler } from "../src/http";

// The HTTP endpoint's contract: every HTTP request is answered, completely, and every JSON-RPC
// request in it gets a result or an error under its own id.

const here = dirname(fileURLToPath(import.meta.url));
const registry = buildRegistry(resolve(here, "../../../examples/manifests/tourism")).registry!;

const ARGS = { destination: "Nice", dates: { from: "2027-05-12", to: "2027-05-15" }, travelers: { adults: 2 } };
const call = (id: number | string) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "tourism_search", arguments: ARGS } });
const request = (id: number | string, method: string) => ({ jsonrpc: "2.0", id, method });
const notification = (method: string, params: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", method, params });

/** The notifications a client may send alongside its requests, referring to request `id`. */
const clientNotifications = (id: number | string) => [
  notification("notifications/initialized"),
  notification("notifications/progress", { progressToken: id, progress: 1 }),
  notification("notifications/cancelled", { requestId: id }),
];

function endpoint() {
  let backendCalls = 0;
  const fetchImpl: FetchLike = async () => {
    backendCalls++;
    return new Response(JSON.stringify({ stays: [{ name: "Hotel", location: "Nice", pricePerNight: 90 }], totalMatches: 1 }));
  };
  const handler = createHttpHandler(registry, { bearerToken: "t", invoke: { env: { STAYS_API_URL: "https://stays.example" }, fetchImpl } });
  return { handler, backendCalls: () => backendCalls };
}

/** Sends one request and reads the whole answer, failing (not hanging) if it does not complete. */
async function send(handler: (r: Request) => Promise<Response>, method: string, body?: string | Uint8Array) {
  const response = handler(
    new Request("http://test.local/mcp", {
      method,
      headers: { authorization: "Bearer t", "content-type": "application/json", accept: "application/json, text/event-stream" },
      body,
    }),
  ).then(async (res) => ({ status: res.status, allow: res.headers.get("allow"), text: await res.text() }));
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no complete answer")), 2000);
  });
  return Promise.race([response, late]).finally(() => clearTimeout(timer));
}

interface Answer {
  id: number | string;
  result?: { isError?: boolean; structuredContent?: unknown };
  error?: { code: number };
}

describe("createHttpHandler — every request is answered", () => {
  it.each<[string, unknown, (number | string)[], number]>([
    ["a call on its own", call(1), [1], 1],
    ["two calls in one batch", [call(1), call(2)], [1, 2], 2],
    ["numeric and string ids that read alike", [request(1, "ping"), request("1", "ping")], [1, "1"], 0],
    ["a call with client notifications", [call(1), ...clientNotifications(1)], [1], 1],
    ["client notifications ahead of a call", [...clientNotifications("a"), call("a")], ["a"], 1],
    ["a ping with client notifications", [request(1, "ping"), ...clientNotifications(1)], [1], 0],
    ["a listing and a call with client notifications", [request(1, "tools/list"), call(2), ...clientNotifications(1)], [1, 2], 1],
    ["an unknown method", request(1, "example/unknown"), [1], 0],
  ])("%s", async (_name, body, ids, expectedBackendCalls) => {
    const { handler, backendCalls } = endpoint();
    const res = await send(handler, "POST", JSON.stringify(body));
    expect(res.status).toBe(200);
    const parsed = JSON.parse(res.text) as Answer | Answer[];
    const answers = Array.isArray(parsed) ? parsed : [parsed];
    expect(answers.map((a) => a.id)).toEqual(ids);
    for (const answer of answers) expect(answer.result ?? answer.error).toBeDefined();
    expect(backendCalls()).toBe(expectedBackendCalls);
  });

  it("accepts notifications on their own with 202", async () => {
    const { handler } = endpoint();
    const res = await send(handler, "POST", JSON.stringify(clientNotifications(1)));
    expect(res.status).toBe(202);
  });

  it.each(["GET", "HEAD", "PUT", "PATCH", "OPTIONS"])("serves POST and DELETE only: %s is 405", async (method) => {
    const { handler } = endpoint();
    const res = await send(handler, method);
    expect(res.status).toBe(405);
    expect(res.allow).toBe("POST, DELETE");
  });

  it("answers DELETE with 200", async () => {
    const { handler } = endpoint();
    expect((await send(handler, "DELETE")).status).toBe(200);
  });

  it("keeps the bearer-token gate ahead of everything else", async () => {
    const { handler } = endpoint();
    const res = await handler(new Request("http://test.local/mcp", { method: "GET", headers: { accept: "text/event-stream" } }));
    expect(res.status).toBe(401);
  });

  it.each<[string, unknown]>([
    ["two calls", [call(1), call(1)]],
    ["a call and a listing", [call("a"), request("a", "tools/list")]],
  ])("requires distinct request ids within a batch (%s), checked before anything runs", async (_name, body) => {
    const { handler, backendCalls } = endpoint();
    const res = await send(handler, "POST", JSON.stringify(body));
    expect(res.status).toBe(400);
    expect(JSON.parse(res.text)).toMatchObject({ error: { code: -32600 } });
    expect(backendCalls()).toBe(0);
  });

  it.each<[string, string]>([
    ["as sent by a client", ""],
    ["after one byte-order mark", "\uFEFF"],
    ["after two byte-order marks", "\uFEFF\uFEFF"],
  ])("applies the distinct-id requirement to exactly what it runs (%s)", async (_name, prefix) => {
    const { handler, backendCalls } = endpoint();
    const res = await send(handler, "POST", prefix + JSON.stringify([call(1), call(1)]));
    expect(res.status).toBe(400);
    expect(backendCalls()).toBe(0);
  });

  it("applies the batch limit first", async () => {
    const { handler, backendCalls } = endpoint();
    const batch = Array.from({ length: MAX_BATCH_SIZE + 1 }, () => call(1));
    const res = await send(handler, "POST", JSON.stringify(batch));
    expect(res.status).toBe(400);
    expect(JSON.parse(res.text)).toMatchObject({
      error: { code: -32600, message: `Invalid Request: Batch must not exceed ${MAX_BATCH_SIZE} messages` },
    });
    expect(backendCalls()).toBe(0);
  });

  it("measures the size limit on the bytes it receives", async () => {
    const { handler } = endpoint();
    const encoder = new TextEncoder();
    const head = encoder.encode('{"jsonrpc":"2.0","id":1,"method":"ping","params":{"note":"');
    const tail = encoder.encode('"}}');
    // Not valid UTF-8, so the decoded text is longer in bytes than what was sent.
    const body = new Uint8Array(head.length + 2 * 1024 * 1024 + tail.length).fill(0xff);
    body.set(head);
    body.set(tail, body.length - tail.length);
    const res = await send(handler, "POST", body);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toMatchObject({ id: 1, result: {} });
  });

  it.each<[string, string, number, number]>([
    ["a body that is not JSON", "{", 400, -32700],
    ["a body that is not JSON-RPC", "{}", 400, -32700],
    ["a body over the size limit", JSON.stringify("a".repeat(4 * 1024 * 1024 + 1)), 413, -32000],
  ])("refuses %s", async (_name, body, status, code) => {
    const { handler } = endpoint();
    const res = await send(handler, "POST", body);
    expect(res.status).toBe(status);
    expect(JSON.parse(res.text)).toMatchObject({ error: { code } });
  });
});
