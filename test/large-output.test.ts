// OTRK-18: the BUILT program writes into a pipe whose reader is slow or gone.
// On macOS and Linux Node writes to a pipe asynchronously, so a program that
// ends itself with process.exit loses what is still waiting. This file runs on
// all three systems (the CI start-file job runs it too).
import { afterAll, expect, test } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const bin = resolve("dist/bin/opum-tracker.js");
const LARGE = 500_000;
const PAUSE_MS = 1_500;

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "otrk18-output-"));
  created.push(dir);
  return dir;
}

/** A project of `count` task records, each with these fields on top. */
function project(count: number, fields: Record<string, unknown>): string {
  const root = tempDir();
  const tasks = join(root, ".quest", "tasks");
  mkdirSync(tasks, { recursive: true });
  const base = JSON.parse(
    readFileSync("test/fixtures/legacy/.quest/tasks/OTRK-102.json", "utf8"),
  ) as Record<string, unknown>;
  for (let index = 1; index <= count; index += 1) {
    const id = `OTRK-${index}`;
    writeFileSync(
      join(tasks, `${id}.json`),
      JSON.stringify({ ...base, id, ...fields }),
    );
  }
  return root;
}

/** No program on PATH, so no git is started and every run prints the same. */
function environment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path") delete env[key];
  }
  env.PATH = tempDir();
  return env;
}

/** What the program writes when nothing can be slow: both streams into files. */
function intoFiles(args: readonly string[]) {
  const dir = tempDir();
  const out = openSync(join(dir, "out"), "w");
  const err = openSync(join(dir, "err"), "w");
  const result = spawnSync(process.execPath, [bin, ...args], {
    env: environment(),
    stdio: ["ignore", out, err],
    timeout: 30_000,
  });
  closeSync(out);
  closeSync(err);
  return {
    status: result.status,
    stdout: readFileSync(join(dir, "out")),
    stderr: readFileSync(join(dir, "err")),
  };
}

/** Both streams into pipes. A slow reader reads nothing until a pause is over,
 * a fast one reads at once. */
function throughPipes(args: readonly string[], reader: "slow" | "fast") {
  const child = spawn(process.execPath, [bin, ...args], {
    env: environment(),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  // Listening and paused: without a listener, Node throws unread output away
  // when a child ends, and the test would not see what was really delivered.
  if (reader === "slow") {
    child.stdout.pause();
    child.stderr.pause();
    setTimeout(() => {
      child.stdout.resume();
      child.stderr.resume();
    }, PAUSE_MS);
  }
  return new Promise<{
    status: number | null;
    stdout: Buffer;
    stderr: Buffer;
  }>((done, reject) => {
    child.once("error", reject);
    child.once("close", (status) =>
      done({
        status,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      }),
    );
  });
}

test("large JSON reaches a slow reader completely", async () => {
  const root = project(100, { title: "t".repeat(8_000) });
  const args = ["--root", root, "--json"];
  const expected = intoFiles(args);
  expect(expected.status).toBe(0);
  expect(expected.stdout.length).toBeGreaterThan(LARGE);

  const slow = await throughPipes(args, "slow");
  expect(slow.stdout.length).toBe(expected.stdout.length);
  expect(slow.stdout.equals(expected.stdout)).toBe(true);
  expect(() => JSON.parse(slow.stdout.toString("utf8"))).not.toThrow();
  expect(slow.status).toBe(0);
});

test("large JSON reaches a fast reader completely", async () => {
  const root = project(100, { title: "t".repeat(8_000) });
  const args = ["--root", root, "--json"];
  const expected = intoFiles(args);
  expect(expected.status).toBe(0);
  expect(expected.stdout.length).toBeGreaterThan(LARGE);

  const fast = await throughPipes(args, "fast");
  expect(fast.stdout.length).toBe(expected.stdout.length);
  expect(fast.stdout.equals(expected.stdout)).toBe(true);
  expect(() => JSON.parse(fast.stdout.toString("utf8"))).not.toThrow();
  expect(fast.status).toBe(0);
});

test("a long error text reaches a slow reader completely", async () => {
  // Every wrong label is one more part of the one line that names the file.
  const root = project(1, { labels: new Array<number>(12_000).fill(1) });
  const args = ["--root", root, "--json"];
  const expected = intoFiles(args);
  expect(expected.status).toBe(1);
  expect(expected.stderr.length).toBeGreaterThan(LARGE);

  const slow = await throughPipes(args, "slow");
  expect(slow.stderr.length).toBe(expected.stderr.length);
  expect(slow.stderr.equals(expected.stderr)).toBe(true);
  expect(slow.status).toBe(1);
});

test("a reader that closes early gets no stack trace, and the exit code is 0", async () => {
  // Without git, or outside a repository root, a warning is printed. So this
  // project is a repository and PATH stays, and stderr can be empty. The native
  // real path is the spelling git answers with, also for a Windows short name.
  const root = realpathSync.native(project(100, { title: "t".repeat(8_000) }));
  expect(spawnSync("git", ["init", "-q", root]).status).toBe(0);
  const child = spawn(process.execPath, [bin, "--root", root, "--json"], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdout.once("data", () => child.stdout.destroy());
  const status = await new Promise((done) => child.once("close", done));
  expect(stderr).toBe("");
  expect(status).toBe(0);
});

test("the process ends by itself after --version, --help, --json and each error", async () => {
  const root = project(1, {});
  const busy = createServer();
  await new Promise<void>((done) => busy.listen(0, "127.0.0.1", done));
  const port = String((busy.address() as AddressInfo).port);
  try {
    for (const [args, status] of [
      [["--version"], 0],
      [["--help"], 0],
      [["--root", root, "--json"], 0],
      [["--no-such-argument"], 2],
      [["--root", join(root, "missing")], 1],
      [["--root", project(1, { labels: [1] })], 1],
      [["--root", root, "--port", port], 1],
    ] as const) {
      // A process that stays is killed by the timeout and has no status.
      expect(intoFiles(args).status, args.join(" ")).toBe(status);
    }
  } finally {
    busy.close();
  }
});

// Windows has no signals to send: a kill there ends any process.
test.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)(
  "the page server ends on %s",
  async (signal) => {
    const child = spawn(
      process.execPath,
      [bin, "--root", project(1, {}), "--port", "0"],
      {
        env: environment(),
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 30_000,
        killSignal: "SIGKILL",
      },
    );
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.includes("Press Ctrl+C")) child.kill(signal);
    });
    const ended = await new Promise((done) =>
      child.once("close", (_status, by) => done(by)),
    );
    expect(ended).toBe(signal);
  },
);
