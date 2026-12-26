// OTRK-18: runs the tests of one file that a title selects, and fails when none
// ran. Vitest itself exits 0 when a title matches nothing, so a renamed test
// would leave a CI step green with nothing run.
//
//   node scripts/run-titled-test.mjs <test file> <title>
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const [file, title] = process.argv.slice(2);
if (!file || !title) {
  throw new Error(
    "usage: node scripts/run-titled-test.mjs <test file> <title>",
  );
}

const work = mkdtempSync(join(tmpdir(), "titled-test-"));
try {
  const report = join(work, "report.json");
  const result = spawnSync(
    process.execPath,
    [
      join(root, "node_modules", "vitest", "vitest.mjs"),
      "run",
      file,
      "-t",
      title,
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${report}`,
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
  } else {
    const ran = JSON.parse(readFileSync(report, "utf8")).numPassedTests;
    if (ran > 0) {
      console.log(`${ran} test(s) ran for the title "${title}"`);
    } else {
      console.error(`no test ran for the title "${title}" in ${file}`);
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
