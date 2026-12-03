#!/usr/bin/env node
// Runs a command with a throwaway Postgres in Docker, for the suites gated on ARCHSTONE_TEST_PG_URL
// (providers/sql/test/support/postgres.ts). The container is removed afterwards, and so is the image
// if a test run pulled it.
//
//   node scripts/with-test-postgres.mjs <command> [args…]
//
// With ARCHSTONE_TEST_PG_URL set, or under CI, Docker is never touched. Without a usable Docker the
// command still runs and those suites skip. ARCHSTONE_TEST_PG_IMAGE selects another image.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants, hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

const URL_VAR = "ARCHSTONE_TEST_PG_URL";
const IMAGE = process.env.ARCHSTONE_TEST_PG_IMAGE || "postgres:18";
const LABEL = "dev.archstone.test-postgres";
const container = `archstone-test-postgres-${process.pid}-${randomBytes(4).toString("hex")}`;

const imagesToRemove = new Set();
let containerRequested = false;
let signal;
let interrupt = () => {};

const say = (message) => console.error(`[test-postgres] ${message}`);

/** Same rule as `runsInCi` in providers/sql/test/support/postgres.ts. */
function runsInCi() {
  const ci = process.env.CI?.trim().toLowerCase();
  return Boolean(ci) && ci !== "0" && ci !== "false";
}

/** Never rejects. Runs in its own process group, so Ctrl+C in the terminal cannot cut it short. */
function docker(args, { timeout = 30_000, env, show = false } = {}) {
  return new Promise((done) => {
    const child = spawn("docker", args, {
      detached: true,
      windowsHide: true,
      timeout,
      killSignal: "SIGKILL",
      env: { ...process.env, ...env },
      stdio: show ? ["ignore", 2, 2] : ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk) => (out += chunk));
    child.stderr?.on("data", (chunk) => (err += chunk));
    child.on("error", (e) => done({ ok: false, out: "", err: e.code === "ENOENT" ? "docker is not installed" : e.message }));
    child.on("exit", (_code, killed) => killed && done({ ok: false, out, err: `docker ${args[0]} did not finish` }));
    child.on("close", (code) => done({ ok: code === 0, out: out.trim(), err: err.trim() }));
    if (show) interrupt = () => child.kill("SIGKILL");
  });
}

/** A setup step: throws when it fails, or when a signal arrived meanwhile. */
async function step(args, options) {
  const result = await docker(args, options);
  if (signal) throw new Error(`interrupted by ${signal}`);
  if (!result.ok) throw new Error(result.err.split("\n")[0] || `docker ${args[0]} failed`);
  return result.out;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== "ESRCH";
  }
}

/** Removes what a SIGKILLed run left behind, and takes over deleting an image another run pulled:
 *  Docker refuses while a container uses it, so the last run to finish is the one that succeeds. */
async function adoptEarlierRuns() {
  const fields = ["pid", "host", "pulled"].map((key) => `{{.Label "${LABEL}.${key}"}}`);
  const rows = await step(["ps", "-a", "--filter", `label=${LABEL}`, "--format", ["{{.ID}}", ...fields].join("|")]);
  for (const row of rows.split("\n").filter(Boolean)) {
    const [id, pid, host, pulled] = row.split("|");
    const stale = host === hostname() && !isAlive(Number(pid));
    if (pulled && (stale || pulled === IMAGE)) imagesToRemove.add(pulled);
    if (stale) await docker(["rm", "-f", "-v", id]);
  }
}

async function ensureImage() {
  if ((await docker(["image", "inspect", IMAGE])).ok) return;
  const before = await step(["image", "ls", "-aq", "--no-trunc"]);
  const pull = await docker(["pull", IMAGE], { show: true, timeout: 0 });
  // Ours to delete only if the content is new, not a new tag on an image that was already here.
  const id = (await docker(["image", "inspect", "--format", "{{.Id}}", IMAGE])).out;
  if (id && !before.includes(id)) imagesToRemove.add(IMAGE);
  if (!pull.ok) throw new Error(`could not pull ${IMAGE}`);
}

async function startPostgres() {
  await step(["version", "--format", "{{.Server.Version}}"], { timeout: 10_000 });
  await adoptEarlierRuns();
  await ensureImage();

  const password = randomBytes(16).toString("hex");
  const labels = { [LABEL]: "1", [`${LABEL}.pid`]: process.pid, [`${LABEL}.host`]: hostname(), [`${LABEL}.pulled`]: imagesToRemove.has(IMAGE) ? IMAGE : "" };
  if (signal) throw new Error(`interrupted by ${signal}`);
  containerRequested = true;
  await step(
    ["run", "-d", "--pull", "never", "--name", container, "-p", "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD",
      ...Object.entries(labels).flatMap(([key, value]) => ["--label", `${key}=${value}`]), IMAGE],
    { env: { POSTGRES_PASSWORD: password }, timeout: 60_000 },
  );

  // Over TCP: while it initialises, the image runs a temporary server on the unix socket only.
  const deadline = Date.now() + 60_000;
  for (;;) {
    const ready = await docker(["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"], { timeout: 10_000 });
    if (signal) throw new Error(`interrupted by ${signal}`);
    if (ready.ok) break;
    if (/is not running/.test(ready.err)) throw new Error(`the ${IMAGE} container exited during startup`);
    if (Date.now() > deadline) throw new Error(`${IMAGE} was not ready after 60s`);
    await sleep(200);
  }
  const port = (await step(["port", container, "5432/tcp"])).split("\n")[0].split(":").pop();
  return `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
}

async function cleanUp() {
  if (containerRequested) {
    containerRequested = false;
    const removed = await docker(["rm", "-f", "-v", container]);
    if (!removed.ok && !/no such container/i.test(removed.err)) {
      say(`could not remove the container (${removed.err}). Remove it with: docker rm -f -v ${container}`);
    }
  }
  // Never forced: Docker refuses if any other container uses the image.
  for (const image of imagesToRemove) await docker(["image", "rm", image]);
  imagesToRemove.clear();
}

function runCommand([command, ...args], env) {
  return new Promise((done) => {
    const options = { stdio: "inherit", env: { ...process.env, ...env } };
    // On Windows the command is a .cmd shim, which only a shell can start.
    const child = process.platform === "win32"
      ? spawn([command, ...args].map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)).join(" "), { ...options, shell: true })
      : spawn(command, args, options);
    child.on("error", (e) => {
      say(`could not run ${command}: ${e.message}`);
      done(127);
    });
    child.on("exit", (code, killed) => done(killed ? 128 + constants.signals[killed] : code));
    interrupt = () => {
      // Ctrl+C has already reached the command through the terminal; repeat it only if it is still there.
      setTimeout(() => child.kill(signal), signal === "SIGINT" ? 1_000 : 0);
      setTimeout(() => child.kill("SIGKILL"), 10_000);
    };
  });
}

async function main(command) {
  if (command.length === 0) {
    console.error("usage: node scripts/with-test-postgres.mjs <command> [args…]");
    return 2;
  }
  let code = 0;
  try {
    let env = {};
    if (!process.env[URL_VAR] && !runsInCi()) {
      try {
        env = { [URL_VAR]: await startPostgres() };
      } catch (e) {
        if (!signal) say(`the Postgres suites will be skipped: ${e.message}`);
        await cleanUp();
      }
    }
    if (!signal) code = await runCommand(command, env);
  } finally {
    await cleanUp();
  }
  return code || (signal ? 128 + constants.signals[signal] : 0);
}

// A closed terminal must not stop the cleanup.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(name, () => {
    if (signal) return;
    signal = name;
    interrupt();
  });
}
process.exit(await main(process.argv.slice(2)));
