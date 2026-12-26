// OTRK-18 step 1, point 1: records what the PUBLISHED @opum-ai/tracker 1.0.0
// answers, before any change. The records in test/records/published-1.0.0/
// become the comparison of spec test 17: the page, --json, stdout, stderr and
// exit codes of the new program must equal them, with messages about Bun as
// the only allowed difference.
//
// It runs the published start file under Node with Bun on PATH and no git on
// PATH, against a copy of the test fixtures in a temp directory, and writes
// the records. Nothing is published, and no record file is touched.
//
// Usage: node scripts/record-published-1.0.0.mjs [published-start-file]
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const PLACEHOLDER_WORK = "{{WORK}}";
const PLACEHOLDER_FIXTURES = "{{FIXTURES}}";
const PLACEHOLDER_PORT = "{{PORT}}";

function findExecutable(name) {
  const pathValue = process.env.PATH ?? "";
  for (const entry of pathValue.split(delimiter)) {
    if (entry === "" || !isAbsolute(entry)) continue;
    const candidate = join(entry, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const published =
  process.argv[2] ??
  (() => {
    throw new Error("pass the published start file as the first argument");
  })();
if (!existsSync(published)) {
  throw new Error(`published start file not found: ${published}`);
}

const bun = findExecutable("bun");
if (bun === null) {
  throw new Error(
    "the published 1.0.0 needs Bun on PATH; this recording cannot be made without it",
  );
}

/**
 * The child environment. The bun directory may sit in a folder that also holds
 * git (a Homebrew bun does); bun gets its own bin directory so the recorded
 * run is provably without git, and a stray git in the node directory refuses.
 */
function cleanEnv(home, work) {
  const bunDir = join(work, "bun-bin");
  mkdirSync(bunDir, { recursive: true });
  copyFileSync(bun, join(bunDir, "bun"));
  const nodeDir = dirname(process.execPath);
  for (const dir of [bunDir, nodeDir]) {
    if (existsSync(join(dir, "git")))
      throw new Error(
        `git exists in ${dir}; the record must be made without git on PATH`,
      );
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    const lowered = key.toLowerCase();
    if (lowered === "path" || lowered === "home" || lowered === "userprofile")
      delete env[key];
  }
  env.PATH = [bunDir, nodeDir].join(delimiter);
  env.HOME = home;
  if (process.platform === "win32") env.USERPROFILE = home;
  return env;
}

function run(argv, env, work) {
  const result = spawnSync(process.execPath, [published, ...argv], {
    encoding: "utf8",
    env,
    cwd: work,
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  return result;
}

function normalize(text, work, fixtures) {
  return text
    .split(fixtures)
    .join(PLACEHOLDER_FIXTURES)
    .split(work)
    .join(PLACEHOLDER_WORK);
}

/** Serve, fetch the page, then stop the program. */
async function recordServe(argv, env, work, fixtures) {
  const child = spawn(process.execPath, [published, ...argv], {
    env,
    cwd: work,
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
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              `timed out waiting for the serving line; stdout=${JSON.stringify(stdout)}`,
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
            `the program exited before serving; stderr=${JSON.stringify(stderr)}`,
          ),
        );
      });
    });
    const response = await fetch(url, {
      headers: { host: new URL(url).host },
    });
    const page = await response.text();
    if (response.status !== 200) {
      throw new Error(`GET ${url} answered ${response.status}`);
    }
    const normalized = normalize(
      stdout.replace(url, `http://127.0.0.1:${PLACEHOLDER_PORT}/`),
      work,
      fixtures,
    );
    return {
      stdout: normalized,
      stderr: normalize(stderr, work, fixtures),
      page,
    };
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGTERM");
  }
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "opum-tracker-record-"));
  try {
    const fixtures = join(work, "fixtures");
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
      cpSync(join(root, "test", "fixtures", name), join(fixtures, name), {
        recursive: true,
      });
    const home = join(work, "home");
    mkdirSync(home);
    const env = cleanEnv(home, work);

    const cases = [
      { id: "version", argv: ["--version"] },
      { id: "help", argv: ["--help"] },
      { id: "unknown-argument", argv: ["bogus"] },
      { id: "port-without-value", argv: ["--port"] },
      { id: "port-not-a-number", argv: ["--port", "nope"] },
      {
        id: "root-not-a-directory",
        argv: ["--root", join(work, "no-such-directory")],
      },
      {
        id: "json-legacy",
        argv: ["--json", "--root", join(fixtures, "legacy")],
      },
      { id: "json-new", argv: ["--json", "--root", join(fixtures, "new")] },
      { id: "json-both", argv: ["--json", "--root", join(fixtures, "both")] },
      { id: "json-none", argv: ["--json", "--root", join(fixtures, "none")] },
      {
        id: "json-locations",
        argv: ["--json", "--root", join(fixtures, "locations")],
      },
      {
        id: "json-malformed",
        argv: ["--json", "--root", join(fixtures, "malformed")],
      },
      {
        id: "json-unknown-version",
        argv: ["--json", "--root", join(fixtures, "unknown-version")],
      },
      {
        id: "json-unknown-schema",
        argv: ["--json", "--root", join(fixtures, "unknown-schema")],
      },
    ];

    const recorded = [];
    for (const entry of cases) {
      const result = run(entry.argv, env, work);
      recorded.push({
        id: entry.id,
        argv: entry.argv.map((arg) => normalize(arg, work, fixtures)),
        exit: result.status,
        stdout: normalize(result.stdout ?? "", work, fixtures),
        stderr: normalize(result.stderr ?? "", work, fixtures),
      });
    }

    const serve = {
      id: "serve-legacy",
      argv: ["--root", join(fixtures, "legacy"), "--port", "0"],
    };
    const served = await recordServe(serve.argv, env, work, fixtures);

    const out = join(root, "test", "records", "published-1.0.0");
    mkdirSync(out, { recursive: true });
    writeFileSync(
      join(out, "cases.json"),
      `${JSON.stringify({ cases: recorded, serve: { ...serve, argv: serve.argv.map((arg) => normalize(arg, work, fixtures)), stdout: served.stdout, stderr: served.stderr } }, null, 2)}\n`,
    );
    writeFileSync(join(out, "page.html"), served.page);

    const bunVersion = spawnSync(bun, ["--version"], {
      encoding: "utf8",
    }).stdout.trim();
    writeFileSync(
      join(out, "README.md"),
      [
        "# Published 1.0.0 records",
        "",
        "What the published `@opum-ai/tracker` 1.0.0 answers, recorded before any",
        "change of OTRK-18 step 1. Spec test 17 compares the new program against",
        "these records; the only allowed difference is messages about Bun.",
        "",
        `Recorded by \`scripts/record-published-1.0.0.mjs\` on ${process.platform}/${process.arch}`,
        `with Bun ${bunVersion} and Node ${process.version}, from the published`,
        "`@opum-ai/tracker` 1.0.0 start file. The program ran with Bun on PATH and",
        "no git on PATH, in an empty temp directory, against a copy of `test/fixtures/`.",
        "",
        "Placeholders in `cases.json`: `{{WORK}}` is the temp work directory,",
        "`{{FIXTURES}}` is its `fixtures/` copy, `{{PORT}}` is the OS-chosen port of",
        "the serve case.",
        "",
      ].join("\n"),
    );

    process.stdout.write(
      `recorded ${recorded.length} cases and the page into test/records/published-1.0.0/ (bun ${bunVersion})\n`,
    );
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

process.exitCode = await main();
