# CLAUDE.md

Guidance for Claude Code and other coding agents working in this repository.

## What this is

Archstone — a **compiler** for AI capabilities. A business describes what it can do once, in CDL
(the Capability Definition Language); the compiler lowers that to a target-agnostic IR, and
emitters generate what an agent needs. MCP today, other protocols as they arrive.

It is **not** an MCP server. It generates one, and that distinction is the product: change the
protocol and you regenerate rather than rewrite.

## Where development happens

This repository is the home of the core — CDL, the compiler, the IR, emitters, runtime, CLI,
embedded SDK and provider adapters. Issues, pull requests, CI and releases belong here, and so
does every core change — there is no other tree it has to be made in first.

Planning material — product strategy, commercial artifacts, pricing, research — lives in a
private repository and always will. What reaches this one is the work and the technical argument
for it, never the commercial reasoning behind choosing it.

The hosted commercial product will live in its own separate repository and depend on
`@archstone/*` from npm. **The core must never depend on it.** That direction is permanent and is
the mechanical form of the open-core commitment in
[`docs/adr/0005-open-core-boundary-artifact-guarantee.md`](docs/adr/0005-open-core-boundary-artifact-guarantee.md).

## Branches

Every change goes through a branch and a pull request, including a one-line edit. Name the branch
for what the task **is**, with one of exactly three prefixes:

| Prefix | For |
|---|---|
| `feature/` | new capability, new docs, a decision record, a refactor — anything additive or structural |
| `bug/` | a defect in shipped behaviour, fixed on the normal review cadence |
| `hotfix/` | a defect fixed *out of cadence*, because something is broken for users now |

`bug/` and `hotfix/` are separated by urgency, not severity: the same defect is a `bug/` when it
can wait for review and a `hotfix/` when it cannot.

**Never `claude/`, or any other prefix naming the tool that wrote the change.** What wrote it is
already in the commit trailer and the PR author. A branch name exists so a reader can decide
whether the change is on their path, and a prefix that sorts every agent's work into one bucket
regardless of what it does tells them nothing.

## The changelog

- Every PR adds a fragment, `changelog.d/<slug>.<category>.md` (not a line in `CHANGELOG.md`,
  which conflicts with every other open PR), or carries a `Changelog: none — <reason>` trailer
  (commit or PR description). Never edit a released `## [x.y.z]` section; a genuine correction
  takes `Changelog-correction: <x.y.z> — <reason>`. Both are CI
  checks; see [`CONTRIBUTING.md`](CONTRIBUTING.md#the-changelog).

## Commands

```bash
pnpm install
pnpm lint                 # eslint
pnpm typecheck            # tsc, strict
pnpm test                 # vitest — includes the end-to-end MCP demo
pnpm apply   examples/manifests/booking     # validate + lower to IR
pnpm build   examples/manifests/tourism     # portable IR artifact
pnpm serve   examples/manifests/tourism     # emit MCP tools over stdio
pnpm verify  examples/manifests/tourism     # replay a fixture, report drift
```

Node 22+ · pnpm 11+. A single test file: `pnpm exec vitest run packages/compiler/test/compile.test.ts`. Tests import workspace packages by name, which resolves to their `dist/`, so after editing a package's `src/`, rebuild it first (`pnpm --filter @archstone/<package> build`) — otherwise vitest runs the last-built code, not your edits. `pnpm test` builds everything first, so use that when in doubt.

## The pipeline

`packages/schema` (load + shape-validate manifests) → `packages/compiler` (semantic validation,
lowering to IR, JSONPath and fingerprint helpers) → `packages/emitter-support` (IR indexing,
semantic-type → JSON-Schema lowering, response mapping — the shared substrate for every emitter,
MCP-SDK-free and fs-free) → `packages/runtime` (Registry-from-disk, MCP emitter and transport,
verify) → `packages/cli`. `providers/rest` is the only package that touches HTTP.

Layer rules that are not style preferences:

- The MCP SDK appears only in MCP-transport modules. Semantic-type → JSON-Schema lowering lives
  only in `emitter-support`, never in the compiler or IR, and is shared rather than
  re-implemented per target.
- CDL is business-only. URLs, auth and HTTP verbs belong in a binding, never in a
  `*.capability.yaml`.
- The authoring server (`archstone author`,
  [ADR-0024](docs/adr/0024-self-hosted-authoring-server.md), Proposed, not built yet) is a tool
  surface over the compiler, not an emitter: a hand-defined tool list, never derived from an IR. Its
  listener, sign-in and approvals stay in `packages/cli`, out of the compiler, IR and runtime; one
  transport module there imports the MCP server SDK and one auth module imports its `server/auth`.
  It makes no outbound HTTP call of its own.
- Don't build a feature ahead of the schema that defines it.

## Things that are guarantees, not implementation details

Read the decision before changing any of these — each is a published ADR in
[`docs/adr/`](docs/adr/), with the alternatives that were refused:

- **An undeclared provider field never reaches a model.** Unmapped fields are dropped at the
  mapping boundary. There is no flag, no per-binding escape hatch, no trusted-provider mode.
- **`archstone build` and `archstone serve` never require a network call, an account or a key.**
  No telemetry, licence check or registry lookup may enter that path, however convenient.
- **`effect` (`read` / `write` / `irreversible`) is human-confirmed, never inferred.** It is the
  difference between looking up a price and charging a card, and no specification states it.

## Generative AI

This project is written with substantial AI assistance and says so — see
[`README.md`](README.md#how-this-project-uses-generative-ai) for the stance and
[`CONTRIBUTING.md`](CONTRIBUTING.md#generative-ai) for what is asked of contributors. The rule
that matters for an agent working here: **a patch nobody can explain does not merge.** Structural
decisions are ADRs, argued by a person, before the code.
