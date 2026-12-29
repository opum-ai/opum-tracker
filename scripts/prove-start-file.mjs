// OTRK-18: proves the packed @opum-ai/tracker on a real Node on Linux, macOS
// and Windows, for spec test 18 (first part) and spec test 19.
//
//   - It packs the package and installs the tarball with npm into a prefix
//     whose path contains a space, with --ignore-scripts, so no lifecycle
//     script runs on the runner.
//   - Spec test 18: the packed program starts on Node with no Bun on PATH and
//     shows the page; --version prints the manifest version; an argument with
//     a space arrives whole (a wrong folder is named, exit 1).
//   - Spec test 19: the published @opum-ai/tasks@1.0.1 and
//     @opum-ai/context@1.0.1 are installed with npm, and the tracker's own
//     src/data/start-program.ts finds and starts both. A probe package
//     installed the same way receives an argument containing &, % and "
//     whole. For all three, on every system, the first word of what is
//     started is the Node that runs this script.
//
// The compiled program must exist: run the build before this script.
// Nothing is published.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isMain } from "./is-main.mjs";
import { isolateNpmEnv } from "./npm-env.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TASKS_VERSION = "1.0.1";
const CONTEXT_VERSION = "1.0.1";
const PROBE_ARGUMENT = 'a&b%c"d';

const startProgramPath = join(root, "dist", "data", "start-program.js");
if (!existsSync(startProgramPath)) {
  throw new Error(
    `dist/data/start-program.js is missing; run the build before this script`,
  );
}
const { planStart, startRuleProject } = await import(
  pathToFileURL(startProgramPath).href
);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    ...options,
  });
  if (result.error)
    throw new Error(`${command} could not run: ${result.error.message}`);
  return result;
}

function runChecked(command, args, options = {}) {
  const result = run(command, args, options);
  if (result.status !== 0)
    throw new Error(
      `${command} ${args.join(" ")} exited ${result.status}: ${result.stderr || result.stdout}`,
    );
  return result;
}

function npmInvocation() {
  const execDir = dirname(process.execPath);
  const candidates = [
    join(execDir, "node_modules", "npm", "bin", "npm-cli.js"),
    join(execDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    process.env.npm_execpath,
  ];
  for (const candidate of candidates) {
    if (
      typeof candidate === "string" &&
      candidate !== "" &&
      existsSync(candidate)
    )
      return { command: process.execPath, prefix: [candidate] };
  }
  if (process.platform !== "win32") return { command: "npm", prefix: [] };
  throw new Error("could not locate npm-cli.js beside Node on Windows");
}

function runNpm(args, options = {}) {
  const { command, prefix } = npmInvocation();
  return runChecked(command, [...prefix, ...args], {
    cwd: root,
    env: isolateNpmEnv(),
    ...options,
  });
}

/** The environment the packed program starts in: no Bun anywhere. */
function nodeOnlyEnvironment(home, extraPath) {
  const nodeDir = dirname(process.execPath);
  for (const name of ["bun", "bun.exe"]) {
    if (existsSync(join(nodeDir, name)))
      throw new Error(
        `${join(nodeDir, name)} exists; the proof needs Node without Bun`,
      );
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path") delete env[key];
  }
  env.PATH = [extraPath, nodeDir]
    .filter((entry) => entry !== "")
    .join(delimiter);
  env.HOME = home;
  if (process.platform === "win32") env.USERPROFILE = home;
  return env;
}

/** A folder for PATH that holds Git; a link, so nothing else comes with it. */
async function gitFolder(work) {
  const planned = await planStart("git", [], {
    project: await startRuleProject(work),
    startFolder: work,
    env: process.env,
  });
  const git = planned.argv[0];
  if (process.platform === "win32") return dirname(git);
  const folder = join(work, "git bin");
  mkdirSync(folder);
  symlinkSync(git, join(folder, "git"));
  return folder;
}

/** Spawn the packed program, wait for its serving line, and return the URL. */
function startPackedProgram(bin, args, env, cwd) {
  const child = spawn(process.execPath, [bin, ...args], {
    env,
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return {
    child,
    url: new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              `timed out waiting for the serving line; stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`,
            ),
          ),
        30_000,
      );
      const onData = () => {
        const match = /Serving (http:\/\/127\.0\.0\.1:\d+\/)/.exec(stdout);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      };
      child.stdout.on("data", onData);
      child.once("exit", () => {
        clearTimeout(timer);
        reject(
          new Error(
            `the packed program exited before serving; stderr=${JSON.stringify(stderr)}`,
          ),
        );
      });
    }),
    stderrOf: () => stderr,
  };
}

/** Stop the served program and wait for it to be gone. */
function stopPackedProgram(child) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("the packed program did not stop after SIGTERM"));
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

function packAndInstall(work) {
  const packDir = join(work, "pack");
  mkdirSync(packDir);
  const packed = runNpm([
    "pack",
    "--ignore-scripts",
    "--json",
    "--pack-destination",
    packDir,
  ]);
  const parsed = JSON.parse(packed.stdout);
  const entries = Array.isArray(parsed) ? parsed : Object.values(parsed ?? {});
  const entry =
    entries.find((candidate) => candidate?.name === "@opum-ai/tracker") ??
    entries[0];
  if (!entry?.filename) throw new Error("npm pack reported no tarball");
  const tarball = join(packDir, entry.filename);

  const prefix = join(work, "prefix");
  mkdirSync(prefix, { recursive: true });
  runNpm([
    "install",
    "-g",
    "--prefix",
    prefix,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    tarball,
  ]);
  // npm's global layout: lib/node_modules on POSIX, node_modules on Windows.
  const packageRoot =
    process.platform === "win32"
      ? join(prefix, "node_modules")
      : join(prefix, "lib", "node_modules");
  const manifest = JSON.parse(
    readFileSync(
      join(packageRoot, "@opum-ai", "tracker", "package.json"),
      "utf8",
    ),
  );
  const bin = join(
    packageRoot,
    "@opum-ai",
    "tracker",
    manifest.bin["opum-tracker"].replace(/^\.\//, ""),
  );
  if (!existsSync(bin))
    throw new Error(`npm installed no opum-tracker bin at ${bin}`);
  return { tarball, prefix, bin, manifest };
}

function installPublishedCommands(work) {
  const tools = join(work, "tools");
  mkdirSync(tools, { recursive: true });
  runNpm([
    "install",
    "--prefix",
    tools,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    // Without it npm saves a caret range, and the next install in this folder
    // may move on to a newer release.
    "--save-exact",
    `@opum-ai/tasks@${TASKS_VERSION}`,
    `@opum-ai/context@${CONTEXT_VERSION}`,
  ]);

  const probe = join(work, "probe");
  mkdirSync(join(probe, "bin"), { recursive: true });
  writeFileSync(
    join(probe, "package.json"),
    `${JSON.stringify(
      {
        name: "opum-tracker-start-probe",
        version: "1.0.0",
        bin: { "opum-tracker-start-probe": "./bin/probe.js" },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(probe, "bin", "probe.js"),
    `#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)));\n`,
  );
  runNpm(["install", "--prefix", tools, "--ignore-scripts", probe]);

  // A local --prefix install links the commands into node_modules/.bin.
  const toolsBin = join(tools, "node_modules", ".bin");
  for (const name of [
    "opum-tasks",
    "opum-context",
    "opum-tracker-start-probe",
  ]) {
    const candidate =
      process.platform === "win32"
        ? join(toolsBin, `${name}.cmd`)
        : join(toolsBin, name);
    if (!existsSync(candidate))
      throw new Error(`npm installed no ${name} command at ${candidate}`);
  }
  return toolsBin;
}

/** Plan a start and require that the tracker's own Node is what starts. */
async function planNodeStart(name, args, options) {
  const plan = await planStart(name, args, options);
  if (plan.argv[0] !== process.execPath)
    throw new Error(
      `${name} is started with ${plan.argv[0]}, expected the tracker's own Node ${process.execPath}`,
    );
  return plan;
}

export async function main() {
  // The prefix folder's name carries a space on purpose (spec test 19).
  const work = mkdtempSync(join(tmpdir(), "opum tracker start-file-"));
  try {
    const { bin, manifest } = packAndInstall(work);
    const project = join(work, "project");
    cpSync(join(root, "test", "fixtures", "legacy"), project, {
      recursive: true,
    });
    // The page is read through Opum Tasks, which wants a Git project that is
    // set up.
    writeFileSync(
      join(project, ".quest", "workspace.toml"),
      'schemaVersion = 1\nname = "legacy"\ntaskIdPrefix = "OTRK"\n',
    );
    runChecked("git", ["init", "-q", project]);
    const home = join(work, "home");
    mkdirSync(home);
    const toolsBin = installPublishedCommands(work);

    // Spec test 18, first part: Node, no Bun on PATH, and the page.
    const pageEnv = nodeOnlyEnvironment(home, "");
    const version = run(process.execPath, [bin, "--version"], {
      env: pageEnv,
      cwd: work,
    });
    if (version.status !== 0 || version.stdout.trim() !== manifest.version)
      throw new Error(
        `the packed program printed ${JSON.stringify(version.stdout.trim())} (exit ${version.status}), expected ${JSON.stringify(manifest.version)}`,
      );
    const wrongFolder = run(
      process.execPath,
      [bin, "--root", "no such folder"],
      { env: pageEnv, cwd: work },
    );
    if (
      wrongFolder.status !== 1 ||
      wrongFolder.stderr !== "opum-tracker: no such folder is not a directory\n"
    )
      throw new Error(
        `the packed program answered exit ${wrongFolder.status} with ${JSON.stringify(wrongFolder.stderr)} for a wrong folder, expected exit 1 and the exact one-liner`,
      );
    const served = startPackedProgram(
      bin,
      ["--root", project, "--port", "0"],
      nodeOnlyEnvironment(
        home,
        [toolsBin, await gitFolder(work)].join(delimiter),
      ),
      work,
    );
    let page;
    try {
      const url = await served.url;
      const response = await fetch(url, {
        headers: { host: new URL(url).host },
      });
      page = await response.text();
      if (response.status !== 200)
        throw new Error(`GET ${url} answered ${response.status}`);
    } finally {
      await stopPackedProgram(served.child);
    }
    if (!page.includes("OTRK-102"))
      throw new Error(
        "the packed program's page does not show the fixture task",
      );

    // Spec test 19: the published commands, found and started by the
    // tracker's own start-program rule.
    const startEnv = nodeOnlyEnvironment(home, toolsBin);

    const startOptions = {
      project: await startRuleProject(project),
      startFolder: project,
      env: startEnv,
    };
    const tasks = await planNodeStart(
      "opum-tasks",
      ["--version"],
      startOptions,
    );
    const tasksResult = run(tasks.argv[0], tasks.argv.slice(1), {
      env: tasks.env,
      cwd: work,
    });
    if (tasksResult.status !== 0 || tasksResult.stdout.trim() !== TASKS_VERSION)
      throw new Error(
        `opum-tasks answered exit ${tasksResult.status} with ${JSON.stringify(tasksResult.stdout.trim())}, expected ${TASKS_VERSION}`,
      );

    const context = await planNodeStart(
      "opum-context",
      ["--version"],
      startOptions,
    );
    const contextResult = run(context.argv[0], context.argv.slice(1), {
      env: context.env,
      cwd: work,
    });
    if (
      contextResult.status !== 0 ||
      contextResult.stdout.trim() !== CONTEXT_VERSION
    )
      throw new Error(
        `opum-context answered exit ${contextResult.status} with ${JSON.stringify(contextResult.stdout.trim())}, expected ${CONTEXT_VERSION}`,
      );

    const probe = await planNodeStart(
      "opum-tracker-start-probe",
      [PROBE_ARGUMENT],
      startOptions,
    );
    const probeResult = run(probe.argv[0], probe.argv.slice(1), {
      env: probe.env,
      cwd: work,
    });
    if (
      probeResult.status !== 0 ||
      probeResult.stdout.trim() !== JSON.stringify([PROBE_ARGUMENT])
    )
      throw new Error(
        `the probe received ${JSON.stringify(probeResult.stdout.trim())} (exit ${probeResult.status}), expected the argument with &, % and " whole`,
      );
    process.stdout.write(
      `start-file OK on ${process.platform}/${process.arch}: Node ${process.version}, page from the packed program, ${TASKS_VERSION} and ${CONTEXT_VERSION} found and started, the ${JSON.stringify(PROBE_ARGUMENT)} argument whole, all three started with ${process.execPath}\n`,
    );
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) process.exitCode = await main();
