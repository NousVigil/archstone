// Shared test harness for the Showcase: opens the real manifest, wires the synthetic API in as the
// backend (no network), and runs a scenario row exactly as its fixed arguments describe it,
// through the real runtime (`buildRegistry` + `callTool`), never a mock of it.
//
// Kept free of assertions so the negative-scenario suites that come later can reuse it as is.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRegistry, callTool, type CallResult } from "@archstone/runtime";
import { InMemoryRateLimitCounter, type Registry, type RateLimitCounter } from "@archstone/emitter-support";
import type { CallerContext } from "@archstone/emitter-support";
import { DEMO_APPROVER_KEY, DEMO_ASK_KEY, createApprovalStore, handle, type ApprovalStore } from "../api/wanderlust-api.mjs";
import { DEMO_KEY_A, callerFor } from "../credentials.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const SHOWCASE_DIR = resolve(here, "..");
export const REPO_ROOT = resolve(SHOWCASE_DIR, "../..");
export const MANIFEST_DIR = resolve(SHOWCASE_DIR, "manifest");
export const VARIANT_DIR = resolve(SHOWCASE_DIR, "manifest-variants/misdeclared-pay");

/** Per-test limit for a case that starts the CLI through `tsx`. A cold start transpiles in a new
 *  process, which on a loaded machine can outlast vitest's 5000 ms default. */
export const CLI_TEST_TIMEOUT_MS = 30_000;

export type KeyLabel = "none" | "A" | "B" | "other";

/** A tool call the scenario makes before its own, or (with `approve`) a person deciding an approval.
 *  The person's decision goes straight to the agency's approvals system: it is not an agent's call
 *  and never passes through Archstone. */
export type Step =
  | { tool: string; key: KeyLabel; arguments: Record<string, unknown>; capture?: Record<string, string>; approve?: undefined }
  | { approve: string; decision: "approve" | "reject"; tool?: undefined };

/** The origin tests point the manifest at. https, because a gate's ask goes only to https or loopback. */
export const API_ORIGIN = "https://api.showcase.example";
/** The env every in-process run uses: the agency's origin, and the runtime's secret toward the ask endpoint. */
export const SHOWCASE_ENV = { SHOWCASE_API_URL: API_ORIGIN, SHOWCASE_ASK_TOKEN: DEMO_ASK_KEY };

export interface ScenarioRow {
  id: string;
  negative: { id: string; key?: KeyLabel; arguments?: Record<string, unknown>; tool?: string; capability?: string; [k: string]: unknown } | null;
  group: string;
  mode: "live" | "recorded" | "locked";
  tool: string | null;
  capability: string | null;
  arguments: Record<string, unknown> | null;
  key: KeyLabel;
  setup?: Step[];
  outcome: "success" | "refused" | "unknown-tool" | "recorded" | "locked";
  /** Only on a `refused` row the input contract refuses (S-23); every other refused row is a policy denial. */
  refusal?: "input_invalid";
  /** More fixed calls the live run makes after the main one (S-13). */
  alsoRun?: { label: string; tool: string; key: KeyLabel; arguments: Record<string, unknown> }[];
  /** A fact the card relies on that lives in the tool list (S-12). */
  evidence?: { kind: "tool-description"; tool: string; where: string; phrase: string };
  absent?: true;
  command?: string;
  parent?: string;
  anchor: string;
  test: { file: string; name: string } | null;
  issue: number | null;
  issueUrl: string | null;
  copy: Record<"en" | "ro", { ask: string; happens: string; refused: string }>;
  /** Only on a keyed row: what a visitor's own AI app, connected without a key, will see. */
  ownAi?: Record<"en" | "ro", string>;
}

export interface ScenarioDoc {
  version: number;
  clock: string;
  keys: Record<string, string>;
  scenarios: ScenarioRow[];
}

export function loadScenarios(): ScenarioDoc {
  return JSON.parse(readFileSync(resolve(SHOWCASE_DIR, "scenarios.json"), "utf8")) as ScenarioDoc;
}

/** The fixed clock every scenario is recorded against. */
export const CLOCK_MS = Date.parse(loadScenarios().clock);

export interface BackendSpy {
  /** `METHOD /path` of every request the synthetic API received from Archstone, in order. */
  calls: string[];
  fetchImpl: typeof fetch;
  /** This backend's own approvals: each spy gets a fresh store, so no test sees another's approvals. */
  approvals: ApprovalStore;
  /** A person decides an approval, in the agency's approvals system. Not recorded in `calls`. */
  decide: (approvalId: string, decision?: "approve" | "reject") => Promise<Response>;
}

/** A `fetch` that answers from the synthetic API in-process and records what it was asked. */
export function backend(now: number | (() => number) = CLOCK_MS): BackendSpy {
  const calls: string[] = [];
  const approvals = createApprovalStore();
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input as string | URL, init);
    calls.push(`${request.method} ${new URL(request.url).pathname}`);
    return handle(request, { now, approvals });
  }) as typeof fetch;
  const decide = (approvalId: string, decision: "approve" | "reject" = "approve") =>
    handle(
      new Request(`${API_ORIGIN}/v1/approvals/${encodeURIComponent(approvalId)}/decision`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${DEMO_APPROVER_KEY}` },
        body: JSON.stringify({ decision }),
      }),
      { now, approvals },
    );
  return { calls, fetchImpl, approvals, decide };
}

export function openRegistry(dir: string = MANIFEST_DIR): Registry {
  const built = buildRegistry(dir);
  const errors = built.diagnostics.filter((d) => d.severity === "error");
  if (!built.registry || errors.length > 0) {
    throw new Error(`showcase manifest did not build: ${JSON.stringify([...built.issues, ...errors])}`);
  }
  return built.registry;
}

/** The caller a key label stands for. "other" is an accepted credential whose principal is on no list. */
export function callerForLabel(label: KeyLabel): CallerContext | undefined {
  if (label === "other") return { accessToken: DEMO_KEY_A, principal: "demo:stranger" };
  return callerFor(label);
}

export interface RunContext {
  registry: Registry;
  spy: BackendSpy;
  counter?: RateLimitCounter;
}

export function newContext(opts: { now?: number | (() => number); registry?: Registry } = {}): RunContext {
  const now = opts.now ?? CLOCK_MS;
  const clock = typeof now === "function" ? now : () => now;
  return {
    registry: opts.registry ?? openRegistry(),
    spy: backend(now),
    counter: new InMemoryRateLimitCounter(clock),
  };
}

export function call(ctx: RunContext, tool: string, args: Record<string, unknown>, key: KeyLabel = "none"): Promise<CallResult> {
  return callTool(ctx.registry, tool, args, {
    env: SHOWCASE_ENV,
    fetchImpl: ctx.spy.fetchImpl,
    caller: callerForLabel(key),
    rateLimitCounter: ctx.counter,
  });
}

/**
 * The approval flow a gated call needs, done the way an agent and a person do it: the agent requests
 * an approval for exactly `input` (through Archstone), and a person decides it in the agency's own
 * system (not through Archstone). Returns the approval id to pass as the gated call's `approval`.
 */
export async function approve(
  ctx: RunContext,
  kind: "payment" | "cancellation",
  input: Record<string, unknown>,
  key: KeyLabel = "A",
  decision: "approve" | "reject" = "approve",
): Promise<string> {
  const requested = await call(ctx, `wanderlust_request-${kind}-approval`, input, key);
  if (requested.isError) throw new Error(`requesting a ${kind} approval failed: ${JSON.stringify(requested)}`);
  const id = (requested.structuredContent as { approval: { id: string } }).approval.id;
  const decided = await ctx.spy.decide(id, decision);
  if (!decided.ok) throw new Error(`deciding ${id} failed: ${decided.status}`);
  return id;
}

function atPath(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), value);
}

/** Replace a whole-value `"{{name}}"` with the captured JSON value, anywhere in `value`. */
export function fill(value: unknown, captured: Record<string, unknown>): unknown {
  if (typeof value === "string") {
    const m = /^\{\{(\w+)\}\}$/.exec(value);
    return m ? captured[m[1]] : value;
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, captured));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, captured)]));
  }
  return value;
}

/** Run a row's setup steps, then its own call. Returns the final result and everything captured. */
export async function runRow(
  ctx: RunContext,
  row: ScenarioRow,
  overrides: { key?: KeyLabel; arguments?: Record<string, unknown>; tool?: string } = {},
): Promise<{ result: CallResult; captured: Record<string, unknown>; arguments: Record<string, unknown> }> {
  const captured: Record<string, unknown> = {};
  for (const step of row.setup ?? []) {
    if (step.approve !== undefined) {
      const decided = await ctx.spy.decide(String(fill(step.approve, captured)), step.decision);
      if (!decided.ok) throw new Error(`setup decision of ${row.id} failed: ${decided.status} ${await decided.text()}`);
      continue;
    }
    const r = await call(ctx, step.tool, fill(step.arguments, captured) as Record<string, unknown>, step.key);
    if (r.isError) throw new Error(`setup step ${step.tool} of ${row.id} failed: ${JSON.stringify(r)}`);
    for (const [name, path] of Object.entries(step.capture ?? {})) captured[name] = atPath(r.structuredContent, path);
  }
  const args = fill(overrides.arguments ?? row.arguments ?? {}, captured) as Record<string, unknown>;
  const result = await call(ctx, overrides.tool ?? row.tool ?? "", args, overrides.key ?? row.key);
  return { result, captured, arguments: args };
}

export const textOf = (r: CallResult): string => r.content.map((c) => c.text).join("\n");
