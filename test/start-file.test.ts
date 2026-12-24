// OTRK-15: tests for bin/opum-tracker.cjs, the published Node start file.
// They run the .cjs with a real Node and prove the Bun search, the version
// check, refusal, argument and exit-code pass-through, signal handling and
// bunfig.toml/.env isolation. The pure search and version helpers are imported
// from the start file itself, with no second package file.
import { afterAll, expect, test } from "bun:test";
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

interface ParsedBunVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string;
  readonly raw: string;
}

interface StartFileModule {
  readonly MISSING_MESSAGE: string;
  readonly parseBunVersion: (text: string) => ParsedBunVersion | null;
  readonly isSupportedBunVersion: (
    version: string | ParsedBunVersion,
  ) => boolean;
  readonly findBunCandidates: (
    platform: string,
    env: Record<string, string | undefined>,
    exists: (path: string) => boolean,
  ) => string[];
  readonly tooOldMessage: (version: string) => string;
}

const root = join(import.meta.dir, "..");
const trialRoot = join(root, "dist", "trial");
const startFile = join(root, "bin", "opum-tracker.cjs");
const tsBin = join(root, "bin", "opum-tracker.ts");
const loadStartFile = createRequire(import.meta.url);
const startFileModule = loadStartFile(
  "../bin/opum-tracker.cjs",
) as StartFileModule;
const MISSING_MESSAGE = startFileModule.MISSING_MESSAGE;

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  mkdirSync(trialRoot, { recursive: true });
  const dir = mkdtempSync(join(trialRoot, prefix));
  created.push(dir);
  return dir;
}

function findExecutable(name: string): string | null {
  const pathValue = process.env.PATH ?? "";
  const names = process.platform === "win32" ? [`${name}.exe`] : [name];
  for (const entry of pathValue.split(delimiter)) {
    if (entry === "" || !isAbsolute(entry)) continue;
    for (const candidateName of names) {
      const candidate = join(entry, candidateName);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const foundNode = findExecutable("node");
if (foundNode === null)
  throw new Error("the start-file tests need a real node on PATH");
const nodePath: string = foundNode;
const foundBun = findExecutable("bun");
if (foundBun === null) throw new Error("the start-file tests need Bun on PATH");
const realBunPath: string = foundBun;
const realBunDir = dirname(realBunPath);
const packageVersion = (
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    version: string;
  }
).version;

let loopbackAvailable = false;
try {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(""),
  });
  probe.stop(true);
  loopbackAvailable = true;
} catch {
  loopbackAvailable = false;
}

function cleanEnv(
  pathEntries: readonly string[],
  home: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const lowered = key.toLowerCase();
    if (
      lowered === "path" ||
      lowered === "bun_install" ||
      lowered === "home" ||
      lowered === "userprofile"
    )
      continue;
    env[key] = value;
  }
  env.PATH = pathEntries.join(delimiter);
  env.HOME = home;
  if (process.platform === "win32") env.USERPROFILE = home;
  return { ...env, ...extra };
}

function emptyHome(parent: string): string {
  const home = join(parent, "home");
  mkdirSync(home, { recursive: true });
  return home;
}

function runStart(
  args: readonly string[],
  env: Record<string, string>,
  cwd = root,
): SpawnSyncReturns<string> {
  const result = spawnSync(nodePath, [startFile, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 20_000,
  });
  if (result.error) throw result.error;
  return result;
}

function writeFakeBun(directory: string, script: string): string {
  mkdirSync(directory, { recursive: true });
  const binary = join(directory, "bun");
  writeFileSync(binary, script);
  chmodSync(binary, 0o755);
  return directory;
}

function fakeOldBun(directory: string, version: string): string {
  return writeFakeBun(
    directory,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then\n  printf '%s\\n' '${version}'\n  exit 0\nfi\nexit 1\n`,
  );
}

test("Bun version comparison is numeric and treats a prerelease of 1.3.14 as too old", () => {
  for (const version of [
    "1.3.14",
    "1.3.14+build.1",
    "1.3.15",
    "1.3.15-canary.1",
    "1.4.0-rc.1",
    "1.10.0",
    "2.0.0-canary.1",
  ])
    expect(startFileModule.isSupportedBunVersion(version)).toBe(true);
  for (const version of [
    "1.3.13",
    "1.3.9",
    "1.2.99",
    "0.9.0",
    "1.3.14-canary.1",
    "1.3",
    "1.3.14.1",
    "bun 1.3.14",
    "",
  ])
    expect(startFileModule.isSupportedBunVersion(version)).toBe(false);
  expect(startFileModule.parseBunVersion(" 1.3.14-canary.1\n")).toMatchObject({
    major: 1,
    minor: 3,
    patch: 14,
    prerelease: "canary.1",
  });
  expect(startFileModule.parseBunVersion("not a version")).toBeNull();
});

test("findBunCandidates skips empty and relative PATH entries on POSIX", () => {
  const files = new Set(["/opt/bun/bun"]);
  const found = startFileModule.findBunCandidates(
    "linux",
    { PATH: ":relative/bin:/opt/bun::/other" },
    (candidate) => files.has(candidate),
  );
  expect(found).toEqual(["/opt/bun/bun"]);
});

test("findBunCandidates looks in BUN_INSTALL and home after PATH, so a too old Bun on PATH does not hide a good one", () => {
  const files = new Set([
    "/custom/bin/bun",
    "/home/u/.bun/bin/bun",
    "/path/bin/bun",
  ]);
  const env = {
    PATH: "/no/bun",
    BUN_INSTALL: "/custom",
    HOME: "/home/u",
  };
  expect(
    startFileModule.findBunCandidates("linux", env, (candidate) =>
      files.has(candidate),
    ),
  ).toEqual(["/custom/bin/bun", "/home/u/.bun/bin/bun"]);
  expect(
    startFileModule.findBunCandidates(
      "linux",
      { PATH: "/path/bin", BUN_INSTALL: "/custom", HOME: "/home/u" },
      (candidate) => files.has(candidate),
    ),
  ).toEqual(["/path/bin/bun", "/custom/bin/bun", "/home/u/.bun/bin/bun"]);
  expect(
    startFileModule.findBunCandidates(
      "linux",
      { PATH: "", BUN_INSTALL: "relative", HOME: "/home/u" },
      (candidate) => candidate === "/home/u/.bun/bin/bun",
    ),
  ).toEqual(["/home/u/.bun/bin/bun"]);
});

test("findBunCandidates on Windows starts only bun.exe and resolves npm shims beside them", () => {
  const withFiles = (files: readonly string[]) => {
    const set = new Set(files);
    return (candidate: string) => set.has(candidate);
  };
  expect(
    startFileModule.findBunCandidates(
      "win32",
      { Path: "C:\\tools;C:\\npm" },
      withFiles(["C:\\tools\\bun.exe"]),
    ),
  ).toEqual(["C:\\tools\\bun.exe"]);
  expect(
    startFileModule.findBunCandidates(
      "win32",
      { PATH: "C:\\npm" },
      withFiles(["C:\\npm\\bun.cmd"]),
    ),
  ).toEqual([]);
  expect(
    startFileModule.findBunCandidates(
      "win32",
      { PATH: "C:\\npm" },
      withFiles([
        "C:\\npm\\bun.cmd",
        "C:\\npm\\node_modules\\bun\\bin\\bun.exe",
      ]),
    ),
  ).toEqual(["C:\\npm\\node_modules\\bun\\bin\\bun.exe"]);
  expect(
    startFileModule.findBunCandidates(
      "win32",
      { PATH: "C:\\npm" },
      withFiles(["C:\\npm\\bun", "C:\\npm\\node_modules\\bun\\bin\\bun.exe"]),
    ),
  ).toEqual(["C:\\npm\\node_modules\\bun\\bin\\bun.exe"]);
  expect(
    startFileModule.findBunCandidates(
      "win32",
      {
        PATH: "relative\\dir;C:\\empty",
        BUN_INSTALL: "D:\\bun",
        USERPROFILE: "C:\\Users\\u",
      },
      withFiles(["D:\\bun\\bin\\bun.exe", "C:\\Users\\u\\.bun\\bin\\bun.exe"]),
    ),
  ).toEqual(["D:\\bun\\bin\\bun.exe", "C:\\Users\\u\\.bun\\bin\\bun.exe"]);
});

test("without Bun on PATH and an empty home, the start file names the sentence and exits 6", () => {
  const dir = tempDir("start-no-bun-");
  const emptyBin = join(dir, "bin");
  mkdirSync(emptyBin);
  const env = cleanEnv([emptyBin], emptyHome(dir));
  for (const args of [[], ["--help"], ["--version"]]) {
    const result = runStart(args, env);
    expect(result.status).toBe(6);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(`${MISSING_MESSAGE}\n`);
  }
});

test("a fake too-old Bun is refused with its version and exit 6", () => {
  if (process.platform === "win32") return;
  const dir = tempDir("start-old-bun-");
  const oldDir = fakeOldBun(join(dir, "old"), "1.3.13");
  const result = runStart(["--version"], cleanEnv([oldDir], emptyHome(dir)));
  expect(result.status).toBe(6);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(`${startFileModule.tooOldMessage("1.3.13")}\n`);
});

test("a fake prerelease of 1.3.14 is refused with its version", () => {
  if (process.platform === "win32") return;
  const dir = tempDir("start-prerelease-");
  const oldDir = fakeOldBun(join(dir, "old"), "1.3.14-canary.1");
  const result = runStart(["--version"], cleanEnv([oldDir], emptyHome(dir)));
  expect(result.status).toBe(6);
  expect(result.stderr).toBe(
    `${startFileModule.tooOldMessage("1.3.14-canary.1")}\n`,
  );
});

test("a too-old Bun first is skipped and the next usable Bun starts the program", () => {
  if (process.platform === "win32") return;
  const dir = tempDir("start-two-buns-");
  const oldDir = fakeOldBun(join(dir, "old"), "1.3.13");
  const env = cleanEnv([oldDir, realBunDir], emptyHome(dir));
  const result = runStart(["--version"], env);
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe("1.0.0");
  expect(result.stderr).toBe("");
});

test("with a good Bun, --version prints 1.0.0 and exits 0", () => {
  const dir = tempDir("start-good-bun-");
  const env = cleanEnv([realBunDir], emptyHome(dir));
  const result = runStart(["--version"], env);
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe("1.0.0");
  expect(result.stderr).toBe("");
  expect(packageVersion).toBe("1.0.0");
});

test("an unknown argument still exits 2 under the program", () => {
  const dir = tempDir("start-unknown-");
  const env = cleanEnv([realBunDir], emptyHome(dir));
  const result = runStart(["--not-an-option"], env);
  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain('unknown argument "--not-an-option"');
});

test("arguments with spaces, quotes and an empty string arrive unchanged", () => {
  if (process.platform === "win32") return;
  const dir = tempDir("start-args-");
  const fakeDir = writeFakeBun(
    join(dir, "fake-bun"),
    '#!/usr/bin/env node\nif (process.argv[2] === "--version") { console.log("1.3.14"); process.exit(0); }\nconsole.log(JSON.stringify(process.argv.slice(2)));\n',
  );
  const args = [
    "--root",
    "a folder with spaces",
    'He said "hi"',
    "it's quoted",
    "",
    "--name=a b",
    "$HOME",
  ];
  const env = cleanEnv([fakeDir, dirname(nodePath)], emptyHome(dir));
  const result = runStart(args, env);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  const received = JSON.parse(result.stdout) as string[];
  expect(received[0]).toBe("--no-env-file");
  const configFlag = received[1];
  expect(typeof configFlag).toBe("string");
  if (typeof configFlag !== "string") throw new Error("missing config flag");
  expect(configFlag.startsWith("--config=")).toBe(true);
  const configPath = configFlag.slice("--config=".length);
  expect(isAbsolute(configPath)).toBe(true);
  expect(existsSync(configPath)).toBe(true);
  expect(readFileSync(configPath, "utf8")).toBe("");
  expect(received[2]).toBe(tsBin);
  expect(received.slice(3)).toEqual(args);
});

test("the exit code of the child is passed on", () => {
  if (process.platform === "win32") return;
  const dir = tempDir("start-exit-code-");
  const fakeDir = writeFakeBun(
    join(dir, "fake-bun"),
    "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n  printf '%s\\n' '1.3.14'\n  exit 0\nfi\nexit 7\n",
  );
  const env = cleanEnv([fakeDir], emptyHome(dir));
  const result = runStart(["--version"], env);
  expect(result.status).toBe(7);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitForOutput(
  child: ReturnType<typeof spawn>,
  pattern: RegExp,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for ${pattern}; output: ${output}`));
    }, timeoutMs);
    const onData = (chunk: Buffer | string) => {
      output += chunk.toString();
      if (pattern.test(output)) {
        cleanup();
        resolvePromise(output);
      }
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (!pattern.test(output)) {
        cleanup();
        reject(
          new Error(
            `start file exited before ${pattern}: code ${code}, signal ${signal}`,
          ),
        );
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout?.off("data", onData);
      child.off("error", onError);
      child.off("exit", onExit);
    };
    child.stdout?.on("data", onData);
    child.once("error", onError);
    child.once("exit", onExit);
  });
}

function waitForExit(
  child: ReturnType<typeof spawn>,
  timeoutMs: number,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("timed out waiting for the start file to exit"));
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal });
    });
  });
}

async function waitForPid(path: string, timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const text = readFileSync(path, "utf8").trim();
      if (text !== "") {
        const pid = Number(text);
        if (Number.isInteger(pid) && pid > 0) return pid;
      }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  throw new Error(`timed out waiting for the child pid file ${path}`);
}

async function waitUntilDead(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  throw new Error(`child process ${pid} is still alive`);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function signalBunWrapper(
  directory: string,
  pidFile: string,
  realBun: string,
): string {
  return writeFakeBun(
    directory,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then\n  printf '%s\\n' '1.3.14'\n  exit 0\nfi\nprintf '%s\\n' "$$" > ${shellQuote(pidFile)}\nexec ${shellQuote(realBun)} "$@"\n`,
  );
}

if (process.platform !== "win32") {
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    test(`a ${signal} sent twice to the start file reaches the child once and the start file waits for it`, async () => {
      const dir = tempDir(`start-forward-${signal.toLowerCase()}-`);
      const pidFile = join(dir, "child.pid");
      const signalsFile = join(dir, "signals.json");
      const fakeDir = writeFakeBun(
        join(dir, "fake-bun"),
        `#!/usr/bin/env node
import fs from "node:fs";
if (process.argv[2] === "--version") { process.stdout.write("1.3.14\\n"); process.exit(0); }
const signals = [];
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.stdout.write("ready\\n");
process.on(${JSON.stringify(signal)}, () => {
  signals.push(${JSON.stringify(signal)});
  fs.writeFileSync(${JSON.stringify(signalsFile)}, JSON.stringify(signals));
  if (signals.length === 1) {
    setTimeout(() => {
      process.removeAllListeners(${JSON.stringify(signal)});
      process.kill(process.pid, ${JSON.stringify(signal)});
    }, 80);
  }
});
setInterval(() => {}, 1000);
`,
      );
      const env = cleanEnv([fakeDir, dirname(nodePath)], emptyHome(dir));
      const child = spawn(nodePath, [startFile, "--version"], {
        cwd: dir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let childPid: number | null = null;
      try {
        await waitForOutput(child, /ready/, 10_000);
        childPid = await waitForPid(pidFile, 5_000);
        expect(isAlive(childPid)).toBe(true);
        const exitPromise = waitForExit(child, 10_000);
        expect(child.kill(signal)).toBe(true);
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
        expect(child.kill(signal)).toBe(true);
        const exit = await exitPromise;
        expect(exit.signal).toBe(signal);
        expect(exit.code).toBeNull();
        await waitUntilDead(childPid, 5_000);
        expect(isAlive(childPid)).toBe(false);
        expect(JSON.parse(readFileSync(signalsFile, "utf8"))).toEqual([signal]);
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        if (childPid !== null && isAlive(childPid)) {
          try {
            process.kill(childPid, "SIGKILL");
          } catch {
            // Already gone.
          }
        }
      }
    });
  }

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    test(`a ${signal} to the start file ends a running server cleanly and leaves no child`, async () => {
      if (!loopbackAvailable) return;
      const dir = tempDir(`start-${signal.toLowerCase()}-`);
      const pidFile = join(dir, "child.pid");
      const wrapperDir = signalBunWrapper(
        join(dir, "fake-bun"),
        pidFile,
        realBunPath,
      );
      const env = cleanEnv([wrapperDir], emptyHome(dir));
      const child = spawn(
        nodePath,
        [
          startFile,
          "--root",
          join(root, "test", "fixtures", "legacy"),
          "--port",
          "0",
        ],
        { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      let childPid: number | null = null;
      try {
        await waitForOutput(child, /Press Ctrl\+C to stop\./, 20_000);
        childPid = await waitForPid(pidFile, 10_000);
        expect(isAlive(childPid)).toBe(true);
        const exitPromise = waitForExit(child, 15_000);
        expect(child.kill(signal)).toBe(true);
        const exit = await exitPromise;
        expect(exit.signal).toBe(signal);
        expect(exit.code).toBeNull();
        await waitUntilDead(childPid, 10_000);
        expect(isAlive(childPid)).toBe(false);
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        if (childPid !== null && isAlive(childPid)) {
          try {
            process.kill(childPid, "SIGKILL");
          } catch {
            // Already gone.
          }
        }
      }
    });
  }
}

test("the program does not load configuration from the current folder", () => {
  const dir = tempDir("start-cwd-config-");
  const cwd = join(dir, "cwd");
  mkdirSync(cwd);
  const marker = join(dir, "preload-ran.txt");
  writeFileSync(join(cwd, "bunfig.toml"), 'preload = ["./preload.js"]\n');
  writeFileSync(
    join(cwd, "preload.js"),
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nconsole.log("PRELOAD RAN");\n`,
  );
  writeFileSync(
    join(cwd, ".env"),
    `OPUM_TRACKER_TEST_VALUE=read\nPRELOAD_MARKER=${marker}\n`,
  );
  const env = cleanEnv([realBunDir], emptyHome(dir), {
    PRELOAD_MARKER: marker,
  });
  const result = runStart(["--version"], env, cwd);
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe("1.0.0");
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toContain("PRELOAD RAN");
  expect(existsSync(marker)).toBe(false);
});

test("a Node option that loads the entry through the ESM loader does not make it do nothing", () => {
  const home = tempDir("import-");
  const hook = join(home, "hook.mjs");
  writeFileSync(hook, "export {};\n");
  const result = spawnSync(nodePath, [startFile, "--version"], {
    encoding: "utf8",
    env: cleanEnv([], home, {
      NODE_OPTIONS: `--import ${pathToFileURL(hook).href}`,
    }),
  });
  expect(result.status).toBe(6);
  expect(result.stdout).toBe("");
  expect(result.stderr.trim()).toBe(MISSING_MESSAGE);
});
