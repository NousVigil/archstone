import { describe, expect, it } from "vitest";
import { newWorker } from "./support";

// POST /mcp answers every request, completely.

const MIXED_NOTIFICATIONS = [
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: 1, progress: 1 } },
  { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
];

describe("POST /mcp — every request is answered", () => {
  it("answers every request in a mixed batch", async () => {
    const response = newWorker()
      .fetch("/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }, ...MIXED_NOTIFICATIONS]),
      })
      .then(async (res) => ({ status: res.status, body: (await res.json()) as unknown }));
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("no complete answer")), 2000);
    });
    const answer = await Promise.race([response, late]).finally(() => clearTimeout(timer));
    expect(answer).toMatchObject({ status: 200, body: { id: 1, result: {} } });
  });
});
