// OTRK-11: copied from opum-core scripts/check-package.mjs at
// 0db8fb93129541519e01c790219f47c0aac1014d; adapted for @opum-ai/tracker.
//
// OCORE-3: the package-content check. It asserts that the bytes `npm pack`
// would publish are exactly the declared set and that the manifest carries the
// fields the release needs. It writes and publishes nothing: `npm pack
// --dry-run` builds the file list without producing a tarball, and
// `--ignore-scripts` keeps a lifecycle hook from running.
import { execFile as execFileCallback } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { isMain } from "./is-main.mjs";
import { isolateNpmEnv } from "./npm-env.mjs";

const execFile = promisify(execFileCallback);
const root = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * Exactly the files the published package may contain: the Node start file,
 * its empty Bun config, the Bun-run TypeScript bin, and every `src/` module,
 * with LICENSE and README.md. Tracker has no build step (OTRK-1), so the
 * TypeScript sources are the shipped bytes; every new source module under
 * `src/` appears here too.
 */
export const EXPECTED_FILES = Object.freeze([
  "LICENSE",
  "README.md",
  "bin/empty-bunfig.toml",
  "bin/opum-tracker.cjs",
  "bin/opum-tracker.ts",
  "package.json",
  "src/adapters/data-directory.ts",
  "src/adapters/records/codec.ts",
  "src/application/current-release.ts",
  "src/application/decisions.ts",
  "src/application/issues.ts",
  "src/application/load-tracker.ts",
  "src/application/overview.ts",
  "src/application/planner.ts",
  "src/application/repository.ts",
  "src/cli/error-display.ts",
  "src/cli/main.ts",
  "src/domain/data-directory.ts",
  "src/domain/decision-record.ts",
  "src/domain/milestone-record.ts",
  "src/domain/question-record.ts",
  "src/domain/record-version.ts",
  "src/domain/task-record.ts",
  "src/server/render.ts",
  "src/server/serve.ts",
  "src/version.ts",
]);

/** The manifest's `files` allow-list, in its committed order. */
const DECLARED_FILES = Object.freeze(["bin/", "src/", "LICENSE", "README.md"]);

function sorted(values) {
  return [...values].sort();
}

export function assertFileList(files) {
  const actual = sorted(files);
  const expected = sorted(EXPECTED_FILES);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `the package would contain ${JSON.stringify(actual)}, expected exactly ${JSON.stringify(expected)}`,
    );
  }
}

export function assertManifest(manifest, { release } = {}) {
  if (release === undefined) {
    // The dev publish guard: on dev the package stays `private` so a manual
    // `npm publish` from dev is refused; the release workflow removes the flag
    // from a COPY in its package job and re-checks that copy in release mode.
    if (manifest.private !== true)
      throw new Error(
        `private is ${JSON.stringify(manifest.private)}, expected true on dev (the release package job removes it from its own copy)`,
      );
  } else {
    // Release mode: the packed copy must carry no `private` key at all, or npm
    // refuses to publish it, and it must carry the release version.
    if ("private" in manifest)
      throw new Error(
        `private is present (${JSON.stringify(manifest.private)}), expected it removed from the release copy`,
      );
    if (JSON.stringify(manifest.publishConfig) !== JSON.stringify({ access: "public" }))
      throw new Error(
        `publishConfig is ${JSON.stringify(manifest.publishConfig)}, expected exactly {"access":"public"} in the release copy`,
      );
    if (manifest.version !== release)
      throw new Error(
        `version is ${JSON.stringify(manifest.version)}, expected the release version ${JSON.stringify(release)}`,
      );
  }
  const checks = [
    ["name", manifest.name, "@opum-ai/tracker"],
    ["bin", manifest.bin, { "opum-tracker": "./bin/opum-tracker.cjs" }],
    ["engines.bun", manifest.engines?.bun, ">=1.3.14"],
    ["publishConfig.access", manifest.publishConfig?.access, "public"],
    ["license", manifest.license, "MIT"],
    ["repository.type", manifest.repository?.type, "git"],
    [
      "repository.url",
      manifest.repository?.url,
      "git+https://github.com/opum-ai/opum-tracker.git",
    ],
    ["files", manifest.files, DECLARED_FILES],
  ];
  for (const [field, actual, expected] of checks)
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      throw new Error(
        `${field} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
      );
}

async function main() {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const flag = process.argv.indexOf("--release");
  const release = flag === -1 ? undefined : process.argv[flag + 1];
  if (flag !== -1 && !release) throw new Error("--release needs a version");
  assertManifest(manifest, { release });

  const { stdout } = await execFile(
    "npm",
    ["pack", "--dry-run", "--ignore-scripts", "--json"],
    { cwd: root, maxBuffer: 8 * 1024 * 1024, env: isolateNpmEnv() },
  );
  const parsed = JSON.parse(stdout);
  const entries = Array.isArray(parsed) ? parsed : Object.values(parsed ?? {});
  const entry = entries.find((candidate) => candidate?.name === manifest.name);
  if (!entry?.files) throw new Error("npm pack reported no file list");
  const files = entry.files.map((file) => file?.path);
  assertFileList(files);

  process.stdout.write(
    `package content OK: ${sorted(files).join(", ")}\n`,
  );
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main();
