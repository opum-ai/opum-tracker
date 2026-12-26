// OTRK-18, spec test 17: the new program answers exactly what the published
// 1.0.0 answered. The records were made by scripts/record-published-1.0.0.mjs
// from the published start file, with Bun on PATH and no git on PATH, against
// a copy of test/fixtures/. Every case runs the BUILT program
// (dist/bin/opum-tracker.js) and compares the page, --json, stdout, stderr and
// exit codes byte for byte. The record files are unchanged.
//
// `--json` and the page now come from the commands, so those cases run in a Git
// copy of the fixture with a workspace.toml, with one version of the tools and
// Git on PATH. stdout and the page must still match; what differs from the
// record is written down below: the warning that Git is missing is gone, and a
// broken record is one sentence. The other cases still run with no git on PATH.
//
// The records carry POSIX paths in their placeholders, so on Windows a stream
// whose record holds a path is not compared; exit codes, the page and every
// other stream are. The serve case reads the port from stdout and normalizes
// it back to the record's placeholder.
import { afterAll, describe, expect, test } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeFileSync } from "node:fs";

import {
  gitFolder,
  programEnvironment,
  type ToolVersion,
  toolsPath,
} from "./helpers/tools.ts";

const root = join(import.meta.dirname, "..");
const recordsDir = join(root, "test", "records", "published-1.0.0");
const records = JSON.parse(
  readFileSync(join(recordsDir, "cases.json"), "utf8"),
) as {
  cases: Array<{
    id: string;
    argv: string[];
    exit: number;
    stdout: string;
    stderr: string;
  }>;
  serve: {
    id: string;
    argv: string[];
    stdout: string;
    stderr: string;
  };
};
const pageRecord = readFileSync(join(recordsDir, "page.html"), "utf8");
const bin = join(root, "dist", "bin", "opum-tracker.js");

const created: string[] = [];
const git = gitFolder();
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
  git.remove();
});

/** The fixtures of the good `--json` cases, and who reads each. */
const GOOD: Record<string, readonly ToolVersion[]> = {
  "json-legacy": ["0.15.1", "1.0.1"],
  "json-new": ["1.0.0", "1.0.1"],
  "json-both": ["1.0.0", "1.0.1"],
  "json-none": ["1.0.1"],
  "json-locations": ["0.15.1", "1.0.1"],
};

/** Accepted by Opum Tasks 1.0.1 without a word; 1.0.2 is to refuse them. */
const NEWER_FORMAT = ["json-unknown-version", "json-unknown-schema"];

/**
 * Make the copied fixture of a `--json` case a Git project that Opum Tasks
 * accepts. A fixture without records stays without any.
 */
function asProject(work: Work, id: string): void {
  const name = id.slice("json-".length);
  const fixture = join(work.fixtures, name);
  const data = [".opum/tasks", ".quest"].find((folder) =>
    existsSync(join(fixture, folder)),
  );
  if (data !== undefined)
    writeFileSync(
      join(fixture, data, "workspace.toml"),
      `schemaVersion = 1\nname = "${name}"\ntaskIdPrefix = "OTRK"\n`,
    );
  const result = spawnSync("git", ["init", "-q", fixture]);
  if (result.status !== 0) throw new Error(`git init failed for ${name}`);
}

function runCase(work: Work, argv: readonly string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(
    process.execPath,
    [bin, ...argv.map((arg) => substitute(work, arg))],
    { cwd: work.root, env, encoding: "utf8", timeout: 30_000 },
  );
  if (result.error) throw result.error;
  return result;
}

/** The recorded stderr without the warning for a missing Git. */
function withoutGitWarning(stderr: string): string {
  return stderr.replace(/^Warning: could not run git .*\n/gm, "");
}

interface Work {
  readonly root: string;
  readonly fixtures: string;
  readonly home: string;
}

function workDir(): Work {
  const root = mkdtempSync(join(tmpdir(), "otrk18-published-"));
  created.push(root);
  const fixtures = join(root, "fixtures");
  mkdirSync(fixtures, { recursive: true });
  for (const name of [
    "legacy",
    "new",
    "both",
    "none",
    "locations",
    "malformed",
    "unknown-version",
    "unknown-schema",
  ])
    cpSync(join(import.meta.dirname, "fixtures", name), join(fixtures, name), {
      recursive: true,
    });
  const home = join(root, "home");
  mkdirSync(home);
  return { root, fixtures, home };
}

/** The environment of the recorded run: Node only, no git, empty home. */
function environment(work: Work): Record<string, string> {
  const nodeDir = dirname(process.execPath);
  for (const git of ["git", "git.exe"]) {
    if (existsSync(join(nodeDir, git)))
      throw new Error(
        `${join(nodeDir, git)} exists; the comparison needs a PATH without git`,
      );
  }
  return { PATH: nodeDir, HOME: work.home, USERPROFILE: work.home };
}

/** False on Windows for a recorded text that holds a path. */
function comparedHere(record: string): boolean {
  return (
    process.platform !== "win32" || !/\{\{(FIXTURES|WORK)\}\}/.test(record)
  );
}

function substitute(work: Work, value: string): string {
  return value
    .split("{{FIXTURES}}")
    .join(work.fixtures)
    .split("{{WORK}}")
    .join(work.root);
}

describe("the built program answers exactly what the published 1.0.0 answered", () => {
  test("dist/bin/opum-tracker.js exists (run the build first)", () => {
    expect(existsSync(bin)).toBe(true);
  });

  for (const entry of records.cases.filter(
    (candidate) => !candidate.id.startsWith("json-"),
  )) {
    test(`${entry.id}: stdout, stderr and the exit code equal the record`, () => {
      const work = workDir();
      const result = runCase(work, entry.argv, environment(work));
      expect(result.status, "exit code").toBe(entry.exit);
      if (comparedHere(entry.stdout))
        expect(result.stdout ?? "", "stdout").toBe(
          substitute(work, entry.stdout),
        );
      if (comparedHere(entry.stderr))
        expect(result.stderr ?? "", "stderr").toBe(
          substitute(work, entry.stderr),
        );
    });
  }

  const jsonCases = records.cases.filter((entry) =>
    entry.id.startsWith("json-"),
  );

  test("every --json record is compared by one of the tests below", () => {
    expect(jsonCases.map((entry) => entry.id).sort()).toEqual(
      [...Object.keys(GOOD), ...NEWER_FORMAT, "json-malformed"].sort(),
    );
  });

  function recorded(id: string) {
    const entry = jsonCases.find((candidate) => candidate.id === id);
    if (entry === undefined) throw new Error(`no record ${id}`);
    return entry;
  }

  function fromCommands(id: string, version: ToolVersion) {
    const work = workDir();
    asProject(work, id);
    const env = programEnvironment([toolsPath(version), git.folder], work.home);
    return { work, result: runCase(work, recorded(id).argv, env) };
  }

  for (const [id, versions] of Object.entries(GOOD)) {
    for (const version of versions) {
      test(`${id} with ${version}: stdout and the exit code equal the record`, () => {
        const entry = recorded(id);
        const { work, result } = fromCommands(id, version);
        expect(result.status, "exit code").toBe(entry.exit);
        if (comparedHere(entry.stdout))
          expect(result.stdout, "stdout").toBe(substitute(work, entry.stdout));
        const stderr = withoutGitWarning(entry.stderr);
        if (comparedHere(stderr))
          expect(result.stderr, "stderr").toBe(substitute(work, stderr));
      });
    }
  }

  test("json-malformed: exit 1 and one sentence", () => {
    const { result } = fromCommands("json-malformed", "0.15.1");
    expect(result.status, "exit code").toBe(recorded("json-malformed").exit);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      "opum-tracker: Opum Tasks reports an invalid record.\n",
    );
  });

  // Expected to fail until Opum Tasks 1.0.2 refuses a newer format.
  for (const id of NEWER_FORMAT) {
    test.fails(`${id}: refused as 1.0.0 refused it`, () => {
      const { result } = fromCommands(id, "1.0.1");
      expect(result.status, "exit code").toBe(recorded(id).exit);
    });
  }

  test("serve-legacy: the serving lines and the page equal the record", async () => {
    const work = workDir();
    asProject(work, "json-legacy");
    const child = spawn(
      process.execPath,
      [bin, ...records.serve.argv.map((arg) => substitute(work, arg))],
      {
        cwd: work.root,
        env: programEnvironment([toolsPath("0.15.1"), git.folder], work.home),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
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
    try {
      const url = await new Promise<string>((resolve, reject) => {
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
            resolve(match[1] ?? "");
          }
        };
        child.stdout.on("data", onData);
        child.once("exit", () => {
          clearTimeout(timer);
          reject(
            new Error(
              `the program exited before serving; stderr=${JSON.stringify(stderr)}`,
            ),
          );
        });
      });
      const response = await fetch(url, {
        headers: { host: new URL(url).host },
      });
      expect(response.status).toBe(200);
      expect(await response.text(), "the page").toBe(pageRecord);
      expect(stdout.replace(url, "http://127.0.0.1:{{PORT}}/"), "stdout").toBe(
        substitute(work, records.serve.stdout),
      );
      expect(stderr, "stderr").toBe(
        substitute(work, withoutGitWarning(records.serve.stderr)),
      );
    } finally {
      // Windows cannot remove the work folder while the program runs in it.
      if (child.exitCode === null && child.signalCode === null) {
        const gone = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGTERM");
        await gone;
      }
    }
  });
});
