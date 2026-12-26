// The old page, now built from the commands: it shows what the old reader read,
// no file in src/ reads a record, and a broken record is one sentence.
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { TrackerJson } from "../src/model/json.ts";
import { renderPage } from "../src/server/render.ts";
import { oldReaderJson } from "./helpers/old-reader.ts";
import {
  cleanupProjects,
  createProject,
  lockLargeProjects,
  type Project,
  type ProjectLayout,
  unlockLargeProjects,
} from "./helpers/project.ts";
import {
  gitFolder,
  programEnvironment,
  type ToolVersion,
  toolsPath,
} from "./helpers/tools.ts";

const bin = resolve("dist/bin/opum-tracker.js");
const git = gitFolder();

beforeAll(lockLargeProjects, 600_000);
afterEach(() => {
  cleanupProjects();
});
afterAll(() => {
  unlockLargeProjects();
  git.remove();
});

/** Start the built program, fetch `/`, and end it. */
async function servedPage(
  project: Project,
  version: ToolVersion,
): Promise<string> {
  const child = spawn(
    process.execPath,
    [bin, "--root", project.root, "--port", "0"],
    {
      env: programEnvironment([toolsPath(version), git.folder], project.home),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const gone = new Promise((done) => child.once("exit", done));
  let stdout = "";
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  try {
    const url = await new Promise<string>((done, fail) => {
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        stdout += chunk;
        const match = /Serving (\S+)\n/.exec(stdout);
        if (match) done(match[1] ?? "");
      });
      child.once("exit", () => fail(new Error(`no page: ${stderr}`)));
    });
    const response = await fetch(url);
    return await response.text();
  } finally {
    child.kill("SIGTERM");
    await gone;
  }
}

const READERS = [
  { version: "1.0.0", layout: "new" },
  { version: "1.0.1", layout: "new" },
  { version: "0.15.1", layout: "legacy" },
] as const satisfies ReadonlyArray<{
  version: ToolVersion;
  layout: ProjectLayout;
}>;

for (const { version, layout } of READERS) {
  for (const tasks of [40, 2000] as const) {
    test(`${version}, ${tasks} tasks: the page equals the one from the old reader`, async () => {
      const project = createProject({ tasks, layout, seed: 41 });
      const old = JSON.parse(await oldReaderJson(project.root)) as TrackerJson;
      const expected = renderPage({
        overview: old.overview,
        issues: old.issues,
        release: old.release,
        decisions: old.decisions,
        planner: old.planner,
      });
      const served = await servedPage(project, version);
      expect(served === expected, "the same page").toBe(true);
    }, 120_000);
  }
}

test("a broken record: one sentence, exit 1, and no page", () => {
  const project = createProject({ tasks: 40, layout: "new", seed: 42 });
  writeFileSync(
    join(project.root, project.dataDirectory, "tasks", "DEM-2.json"),
    "{",
  );
  const result = spawnSync(
    process.execPath,
    [bin, "--root", project.root, "--port", "0"],
    {
      env: programEnvironment([toolsPath("1.0.1"), git.folder], project.home),
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  expect(result.stderr).toBe(
    "opum-tracker: Opum Tasks reports an invalid record.\n",
  );
  expect(result.stdout).toBe("");
  expect(result.status).toBe(1);
});

/** Every file in src/ that opens a file or lists a folder, and why it may. */
const MAY_READ = [
  "application/current-release.ts", // package.json
  "application/repository.ts", // workspace.toml, a setting
  "data/file-times.ts", // lists folders; opens nothing
  "data/start-program.ts", // the command file of a program on Windows
];

test("no file in src/ reads a record", () => {
  const src = resolve("src");
  const reading: string[] = [];
  const outside: string[] = [];
  let read = 0;
  for (const entry of readdirSync(src, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    read += 1;
    const file = join(entry.parentPath, entry.name);
    const label = file.slice(src.length + 1).replaceAll("\\", "/");
    const text = readFileSync(file, "utf8");
    if (
      /\b(readFile|readFileSync|readdir|readdirSync|createReadStream|openSync|open)\s*\(/.test(
        text,
      )
    )
      reading.push(label);
    for (const match of text.matchAll(/(?:from|import\()\s*"(\.[^"]+)"/g)) {
      if (!resolve(dirname(file), match[1] ?? "").startsWith(src))
        outside.push(`${label} imports ${match[1]}`);
    }
  }
  expect(read).toBeGreaterThan(25);
  expect(outside).toEqual([]);
  expect(reading.sort()).toEqual(MAY_READ);
});
