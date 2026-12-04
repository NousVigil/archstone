import { describe, it, expect } from "vitest";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRegistry } from "@archstone/runtime";
import { fromIR } from "../src/index";
import { mcpHandler } from "../src/mcp";

// mcpHandler() answers every request, completely. The full matrix is
// runtime/test/http-conformance.test.ts; this pins that the embedded surface has it too.

const here = dirname(fileURLToPath(import.meta.url));
const tourism = resolve(here, "../../../examples/manifests/tourism");
const handler = mcpHandler(fromIR(JSON.parse(JSON.stringify(buildRegistry(tourism).registry!.ir))), { bearerToken: "t" });

const MIXED_NOTIFICATIONS = [
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: 1, progress: 1 } },
  { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
];

/** Sends one request and reads the whole answer, failing (not hanging) if it does not complete. */
async function send(method: string, body?: unknown) {
  const response = handler(
    new Request("http://test.local/mcp", {
      method,
      headers: { authorization: "Bearer t", "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  ).then(async (res) => ({ status: res.status, text: await res.text() }));
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no complete answer")), 2000);
  });
  return Promise.race([response, late]).finally(() => clearTimeout(timer));
}

describe("mcpHandler — every request is answered", () => {
  it("answers every request in a mixed batch", async () => {
    const res = await send("POST", [{ jsonrpc: "2.0", id: 1, method: "ping" }, ...MIXED_NOTIFICATIONS]);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toMatchObject({ id: 1, result: {} });
  });

  it("serves POST and DELETE only", async () => {
    expect((await send("GET")).status).toBe(405);
  });
});
