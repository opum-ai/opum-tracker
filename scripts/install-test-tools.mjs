// OTRK-18: installs the three published test tools OUTSIDE the repository,
// with --ignore-scripts and exact versions, for the tests that read example
// projects through each tool:
//
//   node scripts/install-test-tools.mjs
//
// The parent folder is $OPUM_TEST_TOOLS when it is set, else
// $RUNNER_TEMP/opum-test-tools on a CI runner, else <os-temp>/opum-test-tools.
// test/helpers/tools.ts resolves the same folder, so the tests find what this
// script installed. Without the tools a test fails and names this script; it
// never skips.
//
// Only the public registry is used, whatever a local or committed
// configuration says. No lifecycle script runs: npm gets --ignore-scripts.
// Nothing is published, and nothing is written inside the repository.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isMain } from "./is-main.mjs";
import { isolateNpmEnv } from "./npm-env.mjs";

/** Exact versions, and the folder each installs into under the parent. */
const TOOLS = Object.freeze([
  {
    version: "1.0.0",
    package: "@opum-ai/tasks",
    folder: "tasks-1.0.0",
    command: "opum-tasks",
  },
  {
    version: "1.0.1",
    package: "@opum-ai/tasks",
    folder: "tasks-1.0.1",
    command: "opum-tasks",
  },
  {
    version: "0.15.1",
    package: "@opum-ai/quest",
    folder: "quest-0.15.1",
    command: "quest",
  },
]);

/** The same parent folder test/helpers/tools.ts resolves. Keep both in step. */
export function toolsRoot(env = process.env) {
  if (typeof env.OPUM_TEST_TOOLS === "string" && env.OPUM_TEST_TOOLS !== "")
    return env.OPUM_TEST_TOOLS;
  if (typeof env.RUNNER_TEMP === "string" && env.RUNNER_TEMP !== "")
    return join(env.RUNNER_TEMP, "opum-test-tools");
  return join(tmpdir(), "opum-test-tools");
}

/** npm as the Node beside it runs it, so no shell and no .cmd is needed. */
function npmInvocation(env) {
  const execDir = dirname(process.execPath);
  const candidates = [
    join(execDir, "node_modules", "npm", "bin", "npm-cli.js"),
    join(execDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    env.npm_execpath,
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

function runChecked(command, args, options) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: "inherit",
    ...options,
  });
  if (result.error)
    throw new Error(`${command} could not run: ${result.error.message}`);
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(" ")} exited ${result.status}`);
  return result;
}

/** The folder npm puts the package in; for a scoped name the `@scope/` part
 * stays a folder of its own: `@opum-ai/tasks` lives in `@opum-ai/tasks`. */
function packageFolder(name) {
  return join(...name.split("/"));
}

/** True when the exact version is already installed under `prefix`. */
function installedAtVersion(prefix, name, version) {
  try {
    const manifest = JSON.parse(
      readFileSync(
        join(prefix, "node_modules", packageFolder(name), "package.json"),
        "utf8",
      ),
    );
    return manifest.version === version;
  } catch {
    return false;
  }
}

export async function main() {
  const root = toolsRoot();
  const env = isolateNpmEnv();
  const { command, prefix } = npmInvocation(env);
  mkdirSync(root, { recursive: true });
  const installed = [];
  for (const tool of TOOLS) {
    const folder = join(root, tool.folder);
    const spec = `${tool.package}@${tool.version}`;
    if (!installedAtVersion(folder, tool.package, tool.version)) {
      mkdirSync(folder, { recursive: true });
      runChecked(
        command,
        [
          ...prefix,
          "install",
          "--prefix",
          folder,
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--registry=https://registry.npmjs.org/",
          // A configured registry for the scope would win over the one above.
          "--@opum-ai:registry=https://registry.npmjs.org/",
          spec,
        ],
        { env, cwd: root },
      );
    }
    const bin = join(
      folder,
      "node_modules",
      ".bin",
      process.platform === "win32" ? `${tool.command}.cmd` : tool.command,
    );
    if (!existsSync(bin))
      throw new Error(
        `npm installed no ${tool.command} command at ${bin}; the tests would fail to find it`,
      );
    installed.push(`${spec} in ${folder}`);
  }
  process.stdout.write(
    `test tools installed: ${installed.join("; ")} (parent ${root})\n`,
  );
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main();
