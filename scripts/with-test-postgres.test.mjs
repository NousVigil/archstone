#!/usr/bin/env node
// with-test-postgres.mjs against a fake `docker` on PATH that logs its arguments. Needs no Docker.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "with-test-postgres.mjs");
const PRINT_URL = "console.log(process.env.ARCHSTONE_TEST_PG_URL ?? 'no url')";
const HANG = `${PRINT_URL}; setInterval(() => {}, 1000)`;

// State is files next to it: `down`, `image` (present locally), `ps` (rows to list), `slow-pull`.
const FAKE_DOCKER = `#!/bin/sh
cd "$(dirname "$0")/.." || exit 1
echo "$*" >> log
case "$1 $2" in
  version*) [ ! -e down ] || { echo "Cannot connect to the Docker daemon" >&2; exit 1; } ;;
  ps*) [ ! -e ps ] || cat ps ;;
  "image inspect") [ -e image ] && echo sha256:abc ;;
  "image rm") rm -f image ;;
  pull*) [ ! -e slow-pull ] || { echo pulling >&2; exec sleep 30; }; touch image ;;
  port*) echo 127.0.0.1:54321 ;;
esac
`;

function setup(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "archstone-with-pg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "docker"), FAKE_DOCKER, { mode: 0o755 });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  const path = `${join(dir, "bin")}:/usr/bin:/bin`;
  return {
    /** `interruptOn`: send `signal` to the wrapper alone once this text has been printed. */
    run: (code, { env = {}, interruptOn, signal } = {}) =>
      new Promise((done) => {
        // A bare environment: CI and ARCHSTONE_TEST_PG_URL are set where ci.yml runs this file.
        const child = spawn(process.execPath, [SCRIPT, process.execPath, "-e", code], { env: { PATH: path, ...env } });
        const result = { out: "", err: "" };
        const collect = (key) => (chunk) => {
          result[key] += chunk;
          if (interruptOn && (result.out + result.err).includes(interruptOn)) {
            interruptOn = undefined;
            child.kill(signal);
          }
        };
        child.stdout.on("data", collect("out"));
        child.stderr.on("data", collect("err"));
        child.on("close", (status) => done({ ...result, status }));
      }),
    calls: () => (existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8").trim().split("\n") : []),
  };
}

/** The container started by the run was removed, by name and with its volume. */
function assertContainerRemoved(calls) {
  const name = calls.find((call) => call.startsWith("run "))?.match(/--name (\S+)/)[1];
  assert.ok(name, "a container was started");
  assert.ok(calls.includes(`rm -f -v ${name}`), calls.join("\n"));
}

test("a set URL or CI passes straight through, without calling docker", async (t) => {
  const { run, calls } = setup(t);
  const withUrl = await run(`${PRINT_URL}; process.exit(3)`, { env: { ARCHSTONE_TEST_PG_URL: "postgres://mine" } });
  assert.deepEqual([withUrl.out.trim(), withUrl.status], ["postgres://mine", 3]);
  assert.equal((await run(PRINT_URL, { env: { CI: "true" } })).out.trim(), "no url");
  assert.deepEqual(calls(), []);
});

test("without docker, or with its daemon down, the command runs without the URL", async (t) => {
  const { run, calls } = setup(t, { down: "" });
  for (const [env, reason] of [[{ PATH: "/nonexistent" }, /docker is not installed/], [{}, /Cannot connect/]]) {
    const result = await run(PRINT_URL, { env });
    assert.deepEqual([result.out.trim(), result.status], ["no url", 0]);
    assert.match(result.err, /will be skipped/);
    assert.match(result.err, reason);
  }
  assert.equal(calls().length, 1);
});

test("passes the URL, then removes the container and the image it pulled", async (t) => {
  const { run, calls } = setup(t);
  const result = await run(PRINT_URL);
  assert.equal(result.status, 0);
  const [, password] = result.out.trim().match(/^postgres:\/\/postgres:(\w+)@127\.0\.0\.1:54321\/postgres$/);
  assertContainerRemoved(calls());
  assert.equal(calls().at(-1), "image rm postgres:18");
  assert.ok(!calls().join().includes(password), "the password is not in docker's arguments");
});

test("a failing command keeps its exit code, and an image that was already there stays", async (t) => {
  const { run, calls } = setup(t, { image: "" });
  assert.equal((await run("process.exit(7)")).status, 7);
  assertContainerRemoved(calls());
  assert.ok(!calls().some((call) => /^(pull|image rm)/.test(call)));
});

test("a signal during the command stops it and cleans up", async (t) => {
  const { run, calls } = setup(t);
  const result = await run(HANG, { interruptOn: "postgres://", signal: "SIGTERM" });
  assert.equal(result.status, 143);
  assertContainerRemoved(calls());
  assert.equal(calls().at(-1), "image rm postgres:18");
});

test("a signal during the pull stops it and never runs the command", async (t) => {
  const { run, calls } = setup(t, { "slow-pull": "" });
  const result = await run(PRINT_URL, { interruptOn: "pulling", signal: "SIGINT" });
  assert.deepEqual([result.out, result.status], ["", 130]);
  assert.ok(!calls().some((call) => call.startsWith("run ")));
});

test("removes a dead run's container and its image, and leaves a live run's container alone", async (t) => {
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const ps = [`dead1|${dead}|${hostname()}|postgres:18`, `live1|${process.pid}|${hostname()}|`, `other1|${dead}|another-host|`];
  const { run, calls } = setup(t, { image: "", ps: ps.join("\n") });
  assert.equal((await run("")).status, 0);
  assert.ok(calls().includes("rm -f -v dead1"));
  assert.ok(!calls().some((call) => /live1|other1/.test(call)));
  assert.equal(calls().at(-1), "image rm postgres:18");
});
