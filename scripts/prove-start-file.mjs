// OTRK-15: proves the packed @opum-ai/tracker start file on a real Node.
//
// It packs the package, installs the tarball globally with npm into a
// temporary prefix with --ignore-scripts, and proves three states: without
// Bun, with a too-old Bun (1.3.13), and with Bun 1.3.14. On Windows every state
// runs from cmd and from PowerShell. Nothing is published, and no lifecycle
// script runs on the runner.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isMain } from "./is-main.mjs";
import { isolateNpmEnv } from "./npm-env.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const OLD_BUN_VERSION = "1.3.13";
const GOOD_BUN_VERSION = "1.3.14";
const MISSING_MESSAGE =
  "opum-tracker: Opum Tracker needs Bun 1.3.14 or newer, and Bun was not found. Install it from https://bun.sh, then run this command again.";

function tooOldMessage(version) {
  return `opum-tracker: Opum Tracker needs Bun 1.3.14 or newer; found ${version}. Update it with "bun upgrade", then run this command again.`;
}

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
  if (process.platform !== "win32")
    return { command: "npm", prefix: [] };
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

function bunPlatformPackage() {
  const osName = process.platform === "win32" ? "windows" : process.platform;
  if (osName !== "linux" && osName !== "darwin" && osName !== "windows")
    throw new Error(`no Bun npm package is known for ${process.platform}`);
  const archName =
    process.arch === "x64"
      ? "x64"
      : process.arch === "arm64"
        ? "aarch64"
        : null;
  if (archName === null)
    throw new Error(`no Bun npm package is known for ${process.arch}`);
  return `@oven/bun-${osName}-${archName}`;
}

function findFile(directory, name) {
  if (!existsSync(directory)) return null;
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    let stats;
    try {
      stats = statSync(path);
    } catch {
      continue;
    }
    if (stats.isDirectory()) {
      const found = findFile(path, name);
      if (found !== null) return found;
    } else if (entry === name) {
      return path;
    }
  }
  return null;
}

function installRealBun(version, work) {
  const packageName = bunPlatformPackage();
  const destination = join(
    work,
    `bun-${version}-${packageName.replace(/[^A-Za-z0-9]+/g, "-")}`,
  );
  mkdirSync(destination, { recursive: true });
  runNpm([
    "install",
    "--prefix",
    destination,
    "--ignore-scripts",
    "--no-save",
    "--no-package-lock",
    "--no-audit",
    "--no-fund",
    `${packageName}@${version}`,
  ]);
  const binaryName = process.platform === "win32" ? "bun.exe" : "bun";
  const direct = join(
    destination,
    "node_modules",
    ...packageName.split("/"),
    "bin",
    binaryName,
  );
  const binary = existsSync(direct)
    ? direct
    : findFile(join(destination, "node_modules"), binaryName);
  if (binary === null)
    throw new Error(
      `could not find ${binaryName} in ${packageName}@${version}`,
    );
  if (process.platform !== "win32") {
    if (!(statSync(binary).mode & 0o111)) chmodSync(binary, 0o755);
  }
  const checked = run(binary, ["--version"]);
  if (checked.status !== 0 || checked.stdout.trim() !== version)
    throw new Error(
      `${packageName}@${version} reported ${JSON.stringify(checked.stdout.trim())} (exit ${checked.status}), expected ${JSON.stringify(version)}`,
    );
  return { binary, dir: dirname(binary) };
}

function createFakeOldBun(directory) {
  mkdirSync(directory, { recursive: true });
  const binary = join(directory, "bun");
  writeFileSync(
    binary,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then\n  printf '%s\\n' '${OLD_BUN_VERSION}'\n  exit 0\nfi\nexit 1\n`,
  );
  chmodSync(binary, 0o755);
  const checked = run(binary, ["--version"]);
  if (checked.status !== 0 || checked.stdout.trim() !== OLD_BUN_VERSION)
    throw new Error(
      `the fake old Bun reported ${JSON.stringify(checked.stdout.trim())}, expected ${JSON.stringify(OLD_BUN_VERSION)}`,
    );
  return { binary, dir: directory };
}

function createNodeOnlyDirectory(work) {
  const directory = join(work, "node-bin");
  mkdirSync(directory, { recursive: true });
  const target = join(
    directory,
    process.platform === "win32" ? "node.exe" : "node",
  );
  try {
    symlinkSync(process.execPath, target);
  } catch {
    try {
      linkSync(process.execPath, target);
    } catch {
      copyFileSync(process.execPath, target);
      if (process.platform !== "win32") chmodSync(target, 0o755);
    }
  }
  return directory;
}

function stateEnvironment(home, pathEntries) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    const lowered = key.toLowerCase();
    if (
      lowered === "path" ||
      lowered === "bun_install" ||
      lowered === "home" ||
      lowered === "userprofile"
    )
      delete env[key];
  }
  env.PATH = pathEntries.join(delimiter);
  env.HOME = home;
  if (process.platform === "win32") env.USERPROFILE = home;
  return env;
}

function powershellPath() {
  const systemRoot =
    process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows";
  const candidate = join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return existsSync(candidate) ? candidate : "powershell.exe";
}

function invokeInstalled(prefixBin, env, cwd, args = ["--version"]) {
  const line = ["opum-tracker", ...args.map((arg) => (/^[\w-]+$/.test(arg) ? arg : `"${arg}"`))].join(" ");
  if (process.platform === "win32") {
    const shell = process.env.ComSpec || "cmd.exe";
    return [
      {
        label: "cmd",
        result: run(shell, ["/d", "/s", "/c", `"${line}"`], {
          env,
          cwd,
          windowsVerbatimArguments: true,
        }),
      },
      {
        label: "PowerShell",
        result: run(
          powershellPath(),
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            `& ${line}; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`,
          ],
          { env, cwd },
        ),
      },
    ];
  }
  return [
    {
      label: "direct",
      result: run(join(prefixBin, "opum-tracker"), args, {
        env,
        cwd,
      }),
    },
  ];
}

function expectState(state, label, result, expected) {
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (result.status !== expected.status)
    throw new Error(
      `${state} (${label}): exit ${result.status}, expected ${expected.status}; stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`,
    );
  if (stdout.trim() !== expected.stdout)
    throw new Error(
      `${state} (${label}): stdout ${JSON.stringify(stdout.trim())}, expected ${JSON.stringify(expected.stdout)}`,
    );
  if (stderr.trim() !== expected.stderr)
    throw new Error(
      `${state} (${label}): stderr ${JSON.stringify(stderr.trim())}, expected ${JSON.stringify(expected.stderr)}`,
    );
}

export function main() {
  const manifest = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  const work = mkdtempSync(join(tmpdir(), "opum-tracker-start-file-"));
  try {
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
      entries.find((candidate) => candidate?.name === manifest.name) ??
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
    const prefixBin = process.platform === "win32" ? prefix : join(prefix, "bin");
    const installed =
      process.platform === "win32"
        ? join(prefixBin, "opum-tracker.cmd")
        : join(prefixBin, "opum-tracker");
    if (!existsSync(installed))
      throw new Error(`npm installed no opum-tracker bin at ${installed}`);

    const nodeDir = createNodeOnlyDirectory(work);
    const home = join(work, "home");
    mkdirSync(home);
    const cwd = join(work, "cwd");
    mkdirSync(cwd);

    const withoutBun = stateEnvironment(home, [prefixBin, nodeDir]);
    for (const attempt of invokeInstalled(prefixBin, withoutBun, cwd))
      expectState("without Bun", attempt.label, attempt.result, {
        status: 6,
        stdout: "",
        stderr: MISSING_MESSAGE,
      });

    const oldBun =
      process.platform === "win32"
        ? installRealBun(OLD_BUN_VERSION, work)
        : createFakeOldBun(join(work, "old-bun"));
    const tooOld = stateEnvironment(home, [
      prefixBin,
      nodeDir,
      oldBun.dir,
    ]);
    for (const attempt of invokeInstalled(prefixBin, tooOld, cwd))
      expectState("too old Bun", attempt.label, attempt.result, {
        status: 6,
        stdout: "",
        stderr: tooOldMessage(OLD_BUN_VERSION),
      });

    const goodBun = installRealBun(GOOD_BUN_VERSION, work);
    const withBun = stateEnvironment(home, [
      prefixBin,
      nodeDir,
      goodBun.dir,
    ]);
    for (const attempt of invokeInstalled(prefixBin, withBun, cwd))
      expectState("Bun 1.3.14", attempt.label, attempt.result, {
        status: 0,
        stdout: manifest.version,
        stderr: "",
      });
    // An argument with spaces arrives whole, and the program's own failure is kept.
    for (const attempt of invokeInstalled(prefixBin, withBun, cwd, ["--root", "no such folder"]))
      expectState("Bun 1.3.14, a wrong folder", attempt.label, attempt.result, {
        status: 1,
        stdout: "",
        stderr: "opum-tracker: no such folder is not a directory",
      });

    const shells =
      process.platform === "win32" ? "cmd and PowerShell" : "Node";
    process.stdout.write(
      `start-file OK on ${process.platform}/${process.arch}: without Bun, ${OLD_BUN_VERSION}, and ${GOOD_BUN_VERSION} (${shells})\n`,
    );
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) process.exitCode = main();
