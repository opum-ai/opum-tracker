// OTRK-18 (A2): a failed write is no success (design section 4, order point
// 8). `--json > file` on a full disk must end with exit 1 and one sentence,
// a reader that stops early stays exit 0, and EAGAIN (a slow target) is tried
// again, not a failure. The built-program cases run on all three systems.
import { afterAll, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  OutputError,
  outputErrorSentence,
  writeOutput,
  type OutputTarget,
} from "../src/cli/write-output.ts";
import { gitFolder, programEnvironment, toolsPath } from "./helpers/tools.ts";

const bin = resolve("dist/bin/opum-tracker.js");

const created: string[] = [];
const git = gitFolder();
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
  git.remove();
});

/** Opum Tasks, Git, and Node for the shell of the ulimit case. */
function environment(): NodeJS.ProcessEnv {
  return programEnvironment(
    [
      toolsPath("1.0.1"),
      git.folder,
      dirname(process.execPath),
      ...(process.platform === "win32" ? [] : ["/bin", "/usr/bin"]),
    ],
    tempDir(),
  );
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "otrk18-write-"));
  created.push(dir);
  return dir;
}

function errno(code: string, message: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

/** A counted target whose writeSync the test decides; fd -1 is unclassifiable,
 * so the counted way is used. */
function countedTarget(writeSync: (chunk: Uint8Array) => number): OutputTarget {
  return { fd: -1, write: () => true, writeSync };
}

/** A Git repository whose --json output is larger than a small ulimit cut. */
function project(): string {
  const root = tempDir();
  const tasks = join(root, ".quest", "tasks");
  mkdirSync(tasks, { recursive: true });
  const base = JSON.parse(
    readFileSync("test/fixtures/legacy/.quest/tasks/OTRK-102.json", "utf8"),
  ) as Record<string, unknown>;
  for (let index = 1; index <= 100; index += 1) {
    const id = `OTRK-${index}`;
    writeFileSync(
      join(tasks, `${id}.json`),
      JSON.stringify({ ...base, id, title: "t".repeat(8_000) }),
    );
  }
  writeFileSync(
    join(root, ".quest", "workspace.toml"),
    'schemaVersion = 1\nname = "large"\ntaskIdPrefix = "OTRK"\n',
  );
  expect(spawnSync("git", ["init", "-q", root]).status).toBe(0);
  return root;
}

/** One line of stderr, one sentence: the failed write, with the reason. */
function oneSentence(dir: string): string {
  const lines = readFileSync(join(dir, "err"), "utf8").trimEnd().split("\n");
  expect(lines).toHaveLength(1);
  return lines[0] ?? "";
}

test("the counted loop writes until every byte is counted", async () => {
  const delivered: Buffer[] = [];
  const target = countedTarget((chunk) => {
    // Writes two bytes at a time: deliver exactly what the count claims.
    delivered.push(Buffer.from(chunk.subarray(0, 2)));
    return 2;
  });
  expect(await writeOutput("abcdef", target)).toBe("written");
  expect(delivered.map((chunk) => chunk.toString("utf8"))).toEqual([
    "ab",
    "cd",
    "ef",
  ]);
});

test("a write that stops halfway with ENOSPC fails with the one sentence", async () => {
  let calls = 0;
  const target = countedTarget((chunk) => {
    calls += 1;
    if (calls === 1) return chunk.length / 2;
    throw errno("ENOSPC", "ENOSPC: no space left on device, write");
  });
  const failed: unknown = await writeOutput("abcdefgh", target).then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(failed).toBeInstanceOf(OutputError);
  expect(outputErrorSentence(failed)).toBe(
    "opum-tracker: could not write the whole output: ENOSPC: no space left on device, write",
  );
});

test("EAGAIN from writeSync is tried again, and every byte lands", async () => {
  const delivered: Buffer[] = [];
  let eagains = 0;
  const target = countedTarget((chunk) => {
    if (eagains < 2) {
      eagains += 1;
      throw errno("EAGAIN", "EAGAIN: resource temporarily unavailable, write");
    }
    delivered.push(Buffer.from(chunk));
    return chunk.length;
  });
  expect(await writeOutput("abcdefghij", target)).toBe("written");
  expect(eagains).toBe(2);
  expect(Buffer.concat(delivered).toString("utf8")).toBe("abcdefghij");
});

// Windows can send a pipe the counted way; the reader there is just as gone.
test("EPIPE from writeSync is reader-gone", async () => {
  const target = countedTarget(() => {
    throw errno("EPIPE", "EPIPE: broken pipe, write");
  });
  expect(await writeOutput("abc", target)).toBe("reader-gone");
});

test.skipIf(process.platform === "win32")(
  "a pipe reader that stops reading is reader-gone; another stream error fails",
  async () => {
    const dir = tempDir();
    const fifo = join(dir, "fifo");
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    // O_RDWR on a FIFO never blocks, and the descriptor classifies as a pipe.
    const fd = openSync(fifo, "r+");
    try {
      const gone = await writeOutput("x", {
        fd,
        write: (_chunk, callback) => {
          callback(errno("EPIPE", "write EPIPE"));
          return true;
        },
        writeSync: () => 0,
      });
      expect(gone).toBe("reader-gone");
      const failed: unknown = await writeOutput("x", {
        fd,
        write: (_chunk, callback) => {
          callback(errno("EIO", "EIO: i/o error"));
          return true;
        },
        writeSync: () => 0,
      }).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(failed).toBeInstanceOf(OutputError);
      expect(outputErrorSentence(failed)).toBe(
        "opum-tracker: could not write the whole output: EIO: i/o error",
      );
    } finally {
      closeSync(fd);
    }
  },
);

test("the built program with stdout opened read-only exits 1 with one sentence", () => {
  const root = project();
  const dir = tempDir();
  writeFileSync(join(dir, "out"), "");
  const out = openSync(join(dir, "out"), "r");
  const err = openSync(join(dir, "err"), "w");
  const result = spawnSync(process.execPath, [bin, "--root", root, "--json"], {
    env: environment(),
    stdio: ["ignore", out, err],
    timeout: 30_000,
  });
  closeSync(out);
  closeSync(err);
  expect(result.status).toBe(1);
  const sentence = oneSentence(dir);
  expect(sentence).toContain("opum-tracker: could not write the whole output");
  expect(sentence).toContain("EBADF");
});

test.skipIf(process.platform === "win32")(
  "a real partial write under ulimit -f ends with exit 1 and one sentence",
  () => {
    const root = project();
    const dir = tempDir();
    const out = openSync(join(dir, "out"), "w");
    const err = openSync(join(dir, "err"), "w");
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    // The shell ignores XFSZ, so the kernel answers the cut with EFBIG instead
    // of killing the process, and the counted loop reports the failure.
    const script = `ulimit -f 16
trap '' XFSZ
exec node ${quote(bin)} --root ${quote(root)} --json`;
    const result = spawnSync("bash", ["-c", script], {
      env: environment(),
      stdio: ["ignore", out, err],
      timeout: 30_000,
    });
    closeSync(out);
    closeSync(err);
    expect(result.status).toBe(1);
    const sentence = oneSentence(dir);
    expect(sentence).toContain(
      "opum-tracker: could not write the whole output",
    );
    expect(sentence).toContain("EFBIG");
  },
);

test.skipIf(process.platform !== "linux")(
  "stdout to /dev/full ends with exit 1 and one sentence",
  () => {
    const root = project();
    const dir = tempDir();
    const full = openSync("/dev/full", "w");
    const err = openSync(join(dir, "err"), "w");
    const result = spawnSync(
      process.execPath,
      [bin, "--root", root, "--json"],
      { env: environment(), stdio: ["ignore", full, err], timeout: 30_000 },
    );
    closeSync(full);
    closeSync(err);
    expect(result.status).toBe(1);
    const sentence = oneSentence(dir);
    expect(sentence).toContain(
      "opum-tracker: could not write the whole output",
    );
    expect(sentence).toContain("ENOSPC");
  },
);
