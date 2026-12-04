import { describe, it, expect } from "vitest";
import type { IRResourceRegistry, IRTool } from "@archstone/compiler";
import { describeShape } from "@archstone/compiler";
import type { FetchLike } from "@archstone/provider-rest";
import { createGuardedFetch } from "@archstone/provider-rest/guarded-fetch";
import { recordContract } from "../src/verify";

// `observedShape`: what a successful live call actually sent, as paths and types — on every
// outcome that followed one, the refused ones included — and never a value.

const resources: IRResourceRegistry = {
  Stay: [
    { name: "name", required: true, type: { kind: "scalar", semantic: "text" } },
    { name: "rating", required: false, type: { kind: "scalar", semantic: "quantity" } },
  ],
};

function tool(over: Partial<IRTool> = {}): IRTool {
  return {
    id: "tourism.search",
    description: "",
    effect: "read",
    provider: "",
    policies: [],
    lifecycle: "stable",
    input: [],
    output: [{ name: "stays", required: true, type: { kind: "collection", of: "Stay" } }],
    connector: { type: "rest", rest: { baseUrl: "https://x.test", method: "GET", path: "/search" } },
    response: {
      resource: "Stay",
      field: "stays",
      collection: "$.stays[*]",
      fields: [
        { name: "name", path: "$.name" },
        { name: "rating", path: "$.rating" },
      ],
    },
    ...over,
  };
}

const answering = (body: string | null, status = 200): FetchLike => async () => new Response(body, { status });
const record = (t: IRTool, fetchImpl: FetchLike) => recordContract(t, {}, resources, { fetchImpl });

const CANARY = "canary-value-9137";
const full = { stays: [{ name: CANARY, rating: 9137, internal: { token: CANARY, active: true, gone: null } }] };

describe("recordContract — observedShape", () => {
  it.each([
    ["green", full, "green"],
    ["degraded", { stays: [{ name: CANARY }] }, "yellow"],
    ["violation", { stays: [{ title: CANARY }] }, "red"],
  ])("is present on a 2xx body (%s), with paths and types only", async (_label, body, outcome) => {
    const r = await record(tool(), answering(JSON.stringify(body)));
    expect(r.outcome).toBe(outcome);
    expect(r.observedShape).toEqual(describeShape(body));
    expect(JSON.stringify({ ...r, fixture: undefined })).not.toMatch(/canary-value|9137/);
  });

  it("is what a refused recording leaves behind: no fingerprint, no shape, no fixture", async () => {
    const r = await record(tool(), answering(JSON.stringify({ stays: [{}] })));
    expect(r).toMatchObject({ outcome: "red", observedShape: { $: "object", "$.stays": "array", "$.stays[]": "object" } });
    expect([r.fingerprint, r.shape, r.fixture]).toEqual([undefined, undefined, undefined]);
  });

  it("is present when there is no mapping, and when an unmapped pass-through is refused", async () => {
    const body = JSON.stringify(full);
    const unmapped = await record(tool({ response: undefined, output: [] }), answering(body));
    expect(unmapped.observedShape).toEqual(describeShape(full));
    const refused = await record(tool({ response: undefined }), answering(body));
    expect(refused.observedShape).toEqual(describeShape(full));
  });

  it("describes a body that is not JSON as a string, without its text", async () => {
    const r = await record(tool(), answering(`<html>${CANARY}</html>`));
    expect(r.observedShape).toEqual({ $: "string" });
  });

  it("is absent for an empty body, a non-2xx status, and a request that was never answered", async () => {
    const cases = [
      await record(tool(), answering(null, 204)),
      await record(tool(), answering(JSON.stringify(full), 500)),
      await record(tool(), async () => {
        throw new Error("down");
      }),
    ];
    expect(cases.map((r) => "observedShape" in r)).toEqual([false, false, false]);
  });

  it("surfaces a guarded fetch refusal by its code, with nothing observed", async () => {
    const r = await record(tool(), createGuardedFetch({ allowedHosts: [] }));
    expect(r).toEqual({ capabilityId: "tourism.search", outcome: "red", detail: "live request failed: request failed (EHOSTNOTLISTED)" });
  });
});
