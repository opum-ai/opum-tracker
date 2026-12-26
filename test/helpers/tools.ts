// OTRK-18 test helper: the published tools that read the generated example
// projects — Opum Tasks 1.0.0 and 1.0.1, and the older quest 0.15.1 for a
// project that still uses the .quest/ layout. They are installed OUTSIDE the
// repository by scripts/install-test-tools.mjs, with --ignore-scripts and
// exact versions, because the tracker refuses to start programs from inside
// the project, so a development dependency would never be found.
//
// The parent folder is $OPUM_TEST_TOOLS when it is set, else
// $RUNNER_TEMP/opum-test-tools on a CI runner, else <os-temp>/opum-test-tools;
// scripts/install-test-tools.mjs resolves the same folder. Keep the two rules
// in step. Without the tools, toolsPath throws one sentence that says how to
// install them, so a test fails instead of skipping.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import {
  findProgram,
  planStart,
  type StartEnvironment,
} from "../../src/data/start-program.ts";

/** The three published versions the tracker must read, in this spelling. */
export const TOOL_VERSIONS = ["1.0.0", "1.0.1", "0.15.1"] as const;
export type ToolVersion = (typeof TOOL_VERSIONS)[number];

const INSTALLS = {
  "1.0.0": { folder: "tasks-1.0.0", command: "opum-tasks" },
  "1.0.1": { folder: "tasks-1.0.1", command: "opum-tasks" },
  "0.15.1": { folder: "quest-0.15.1", command: "quest" },
} as const satisfies Record<ToolVersion, { folder: string; command: string }>;

/** The parent folder both this helper and scripts/install-test-tools.mjs use. */
function toolsRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (typeof env.OPUM_TEST_TOOLS === "string" && env.OPUM_TEST_TOOLS !== "")
    return env.OPUM_TEST_TOOLS;
  if (typeof env.RUNNER_TEMP === "string" && env.RUNNER_TEMP !== "")
    return join(env.RUNNER_TEMP, "opum-test-tools");
  return join(tmpdir(), "opum-test-tools");
}

/**
 * The folder that holds the commands of one installed version: its
 * `node_modules/.bin`. Throws one sentence naming the install script when the
 * tools are not installed, so a test fails instead of skipping.
 */
export function toolsPath(version: ToolVersion): string {
  const install = INSTALLS[version];
  const bin = join(toolsRoot(), install.folder, "node_modules", ".bin");
  const command =
    process.platform === "win32" ? `${install.command}.cmd` : install.command;
  if (!existsSync(join(bin, command))) {
    throw new Error(
      `the test tools for ${toolLabel(version)} are not installed at ${bin}; install them with \`node scripts/install-test-tools.mjs\``,
    );
  }
  return bin;
}

function toolLabel(version: ToolVersion): string {
  return version === "0.15.1" ? "quest 0.15.1" : `Opum Tasks ${version}`;
}

/** The command name one installed version publishes. */
export function toolCommand(version: ToolVersion): "opum-tasks" | "quest" {
  return INSTALLS[version].command;
}

/** Git as the tracker's own lookup finds it for the tests' own folder. */
const GIT = await findProgram("git", {
  project: process.cwd(),
  startFolder: process.cwd(),
});

/**
 * A folder for PATH that offers Git and no other command of interest, so that
 * a test decides alone which tools there are. A link on this system; on Windows
 * the folder of Git itself, which holds nothing but Git's own programs.
 */
export function gitFolder(): { folder: string; remove: () => void } {
  const git = GIT;
  if (git === null) throw new Error("the tests need git on PATH");
  if (process.platform === "win32")
    return { folder: dirname(git), remove: () => {} };
  const folder = mkdtempSync(join(tmpdir(), "otrk18-git-"));
  symlinkSync(git, join(folder, "git"));
  return {
    folder,
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}

/** The whole environment of one run of the built program. */
export function programEnvironment(
  path: readonly string[],
  home: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: path.join(delimiter), HOME: home };
  if (process.platform === "win32") {
    env.USERPROFILE = home;
    for (const name of ["SystemRoot", "TEMP", "TMP"])
      env[name] = process.env[name];
  }
  return env;
}

export interface ToolRun {
  /** Exit code, or null when the command could not start at all. */
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** The spawn error message, when the command could not start. */
  readonly error: string | null;
}

/**
 * Run one read command of an installed version, started by the tracker's own
 * rule (planStart), against a generated project. The project is a real Git
 * repository, so the tools accept it; the start folder is its root.
 */
export async function runTool(
  version: ToolVersion,
  args: readonly string[],
  options: { project: string; home: string },
): Promise<ToolRun> {
  // The tool itself runs git, so the started program needs the real PATH too.
  // planStart cleans it: only absolute folders outside the project count.
  const env: StartEnvironment = {
    PATH: [toolsPath(version), process.env.PATH ?? ""].join(delimiter),
    HOME: options.home,
    ...(process.platform === "win32" ? { USERPROFILE: options.home } : {}),
  };
  const plan = await planStart(toolCommand(version), args, {
    project: options.project,
    startFolder: options.project,
    env,
  });
  const result = spawnSync(plan.argv[0], plan.argv.slice(1), {
    cwd: options.project,
    env: plan.env,
    encoding: "utf8",
    // A 2,000-task listing is about 2 MB of JSON; collect it without cutting.
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error?.message ?? null,
  };
}
