// OTRK-18, spec test 17: the new program answers exactly what the published
// 1.0.0 answered. The records were made by scripts/record-published-1.0.0.mjs
// from the published start file, with Bun on PATH and no git on PATH, against
// a copy of test/fixtures/. Every case runs the BUILT program
// (dist/bin/opum-tracker.js) with no git on PATH and compares the page,
// --json, stdout, stderr and exit codes byte for byte.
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
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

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

  for (const entry of records.cases) {
    test(`${entry.id}: stdout, stderr and the exit code equal the record`, () => {
      const work = workDir();
      const result = spawnSync(
        process.execPath,
        [bin, ...entry.argv.map((arg) => substitute(work, arg))],
        {
          cwd: work.root,
          env: environment(work),
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      if (result.error) throw result.error;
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

  test("serve-legacy: the serving lines and the page equal the record", async () => {
    const work = workDir();
    const child = spawn(
      process.execPath,
      [bin, ...records.serve.argv.map((arg) => substitute(work, arg))],
      {
        cwd: work.root,
        env: environment(work),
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
      expect(stderr, "stderr").toBe(substitute(work, records.serve.stderr));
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
