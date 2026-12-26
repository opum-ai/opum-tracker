// Ctrl+C and SIGTERM end the running commands, and then the program. The five
// seconds allowed here don't show the 1,500 ms limit on stopping: these tests
// pass without it too. Opum Tasks here is the real one until a flag file is
// there; then it hangs and ignores both signals.
import { afterAll, afterEach, expect, test } from "vitest";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { dirname, join, resolve } from "node:path";

import {
  endStartedPrograms,
  watchFolder,
  watchGroup,
} from "./helpers/leftovers.ts";
import {
  cleanupProjects,
  createProject,
  type Project,
} from "./helpers/project.ts";
import { gitFolder, programEnvironment, toolsPath } from "./helpers/tools.ts";

const bin = resolve("dist/bin/opum-tracker.js");
const git = gitFolder();
/** The hanging tools ignore signals: a failed test must not leave one behind. */
const toolsStarted: Array<() => number[]> = [];
afterEach(async () => {
  // Each program has a process group of its own, so each is ended by it.
  for (const pid of toolsStarted.splice(0).flatMap((started) => started()))
    watchGroup(pid);
  const left = await endStartedPrograms();
  cleanupProjects();
  expect(left).toEqual([]);
});
afterAll(async () => {
  git.remove();
  expect(await endStartedPrograms()).toEqual([]);
});

function hangingTool(project: Project) {
  const folder = join(project.home, "bin");
  const flag = join(project.home, "hang");
  const pids = join(project.home, "pids");
  mkdirSync(folder, { recursive: true });
  const real = realpathSync(join(toolsPath("1.0.1"), "opum-tasks"));
  writeFileSync(
    join(folder, "opum-tasks"),
    `#!/usr/bin/env node
const fs = require("node:fs");
if (fs.existsSync(${JSON.stringify(flag)})) {
  process.on("SIGTERM", () => {});
  process.on("SIGINT", () => {});
  fs.appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
  setInterval(() => {}, 1000);
  // For a test run that is killed, where nothing is left to end this.
  setTimeout(() => process.exit(), 60_000);
} else {
  const run = require("node:child_process").spawnSync(
    process.execPath,
    [${JSON.stringify(real)}, ...process.argv.slice(2)],
    { stdio: "inherit" },
  );
  process.exitCode = run.status ?? 1;
}
`,
  );
  chmodSync(join(folder, "opum-tasks"), 0o755);
  const started = (): number[] =>
    existsSync(pids)
      ? readFileSync(pids, "utf8").split("\n").filter(Boolean).map(Number)
      : [];
  toolsStarted.push(started);
  watchFolder(dirname(project.root));
  return { folder, hang: () => writeFileSync(flag, ""), started };
}

async function until(what: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("it did not happen in time");
    await new Promise((done) => setTimeout(done, 20));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function start(project: Project, folder: string, args: readonly string[]) {
  const child = spawn(
    process.execPath,
    [bin, "--root", project.root, ...args],
    {
      env: programEnvironment([folder, git.folder], project.home),
      stdio: ["ignore", "pipe", "pipe"],
      // A group of its own, so that it can be ended by group like the others.
      detached: true,
      timeout: 30_000,
      killSignal: "SIGKILL",
    },
  );
  const output = { stdout: "", stderr: "" };
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output.stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    output.stderr += chunk;
  });
  const ended = new Promise<NodeJS.Signals | null>((done) =>
    child.once("close", (_code, signal) => done(signal)),
  );
  return { child, output, ended };
}

/** Send the signal and check how, and how fast, everything ends. */
async function expectEnd(
  run: ReturnType<typeof start>,
  signal: "SIGINT" | "SIGTERM",
  started: readonly number[],
): Promise<void> {
  const sent = Date.now();
  run.child.kill(signal);
  expect(await run.ended).toBe(signal);
  // Room for a slow machine; a stop without a limit waits for the hanging tool.
  expect(Date.now() - sent).toBeLessThan(5_000);
  expect(started.length).toBeGreaterThan(0);
  await until(() => !started.some(alive), 1_000);
}

// Windows has no signals to send: a kill there ends any process.
const CASES = test.skipIf(process.platform === "win32");

CASES.each(["SIGINT", "SIGTERM"] as const)(
  "%s while --json waits for a command ends the command, without a message",
  async (signal) => {
    const project = createProject({ tasks: 40, layout: "new", seed: 51 });
    const tool = hangingTool(project);
    tool.hang();
    const run = start(project, tool.folder, ["--json"]);
    await until(() => tool.started().length >= 6);
    await expectEnd(run, signal, tool.started());
    expect(run.output).toEqual({ stdout: "", stderr: "" });
  },
  20_000,
);

CASES.each(["SIGINT", "SIGTERM"] as const)(
  "%s while a page is open ends the commands of the round",
  async (signal) => {
    const project = createProject({ tasks: 40, layout: "new", seed: 52 });
    const tool = hangingTool(project);
    const run = start(project, tool.folder, ["--port", "0"]);
    await until(() => run.output.stdout.includes("Press Ctrl+C"));
    const url = /Serving (\S+)\n/.exec(run.output.stdout)?.[1] ?? "";

    let numbers = "";
    const page = request(new URL("/api/changes", url), {
      headers: { "sec-fetch-site": "same-origin" },
    });
    page.on("response", (response) => {
      response.on("data", (chunk) => {
        numbers += chunk;
      });
      response.on("error", () => {});
    });
    page.on("error", () => {});
    page.end();
    await until(() => numbers.includes("data: 1\n"));

    tool.hang();
    const file = join(
      project.root,
      project.dataDirectory,
      "tasks",
      "DEM-2.json",
    );
    utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    await until(() => tool.started().length >= 6);
    await expectEnd(run, signal, tool.started());
  },
  30_000,
);
