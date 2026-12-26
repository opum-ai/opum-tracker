// OTRK-11: copied from opum-core scripts/check-package.mjs at
// 0db8fb93129541519e01c790219f47c0aac1014d; adapted for @opum-ai/tracker.
//
// OCORE-3: the package-content check. It asserts that the bytes `npm pack`
// would publish are exactly the declared set and that the manifest carries the
// fields the release needs. It writes and publishes nothing: `npm pack
// --dry-run` builds the file list without producing a tarball, and
// `--ignore-scripts` keeps a lifecycle hook from running.
//
// OTRK-18: the package holds only dist/, README.md, LICENSE and package.json,
// and the bin points into dist/; run the build before this check.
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
 * Exactly the files the published package may contain: the compiled `dist/`
 * tree, with LICENSE, README.md and package.json. The program's entry is
 * `dist/bin/opum-tracker.js`; every new source module under `src/` appears
 * here as its compiled `dist/` file too.
 */
export const EXPECTED_FILES = Object.freeze([
  "LICENSE",
  "README.md",
  "dist/adapters/data-directory.js",
  "dist/adapters/records/codec.js",
  "dist/application/current-release.js",
  "dist/application/repository.js",
  "dist/bin/opum-tracker.js",
  "dist/cli/error-display.js",
  "dist/cli/main.js",
  "dist/cli/write-output.js",
  "dist/data/addresses.js",
  "dist/data/answers.js",
  "dist/data/commands.js",
  "dist/data/file-times.js",
  "dist/data/follow.js",
  "dist/data/git-environment.js",
  "dist/data/live.js",
  "dist/data/project-folder.js",
  "dist/data/read-once.js",
  "dist/data/run-command.js",
  "dist/data/settle.js",
  "dist/data/start-program.js",
  "dist/domain/data-directory.js",
  "dist/domain/decision-record.js",
  "dist/domain/milestone-record.js",
  "dist/domain/question-record.js",
  "dist/domain/record-version.js",
  "dist/domain/task-record.js",
  "dist/model/json.js",
  "dist/model/loop.js",
  "dist/model/records.js",
  "dist/model/view.js",
  "dist/server/api.js",
  "dist/server/render.js",
  "dist/server/serve.js",
  "dist/version.js",
  "package.json",
]);

/** The manifest's `files` allow-list, in its committed order. */
const DECLARED_FILES = Object.freeze(["dist/", "LICENSE", "README.md"]);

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
    if (
      JSON.stringify(manifest.publishConfig) !==
      JSON.stringify({ access: "public" })
    )
      throw new Error(
        `publishConfig is ${JSON.stringify(manifest.publishConfig)}, expected exactly {"access":"public"} in the release copy`,
      );
    if (manifest.version !== release)
      throw new Error(
        `version is ${JSON.stringify(manifest.version)}, expected the release version ${JSON.stringify(release)}`,
      );
  }
  // OTRK-17: the package check fails when engines.node is missing, and a Bun
  // engine has no place in a package that runs on Node alone.
  if (manifest.engines?.bun !== undefined)
    throw new Error(
      `engines.bun is ${JSON.stringify(manifest.engines.bun)}, expected no Bun engine`,
    );
  const checks = [
    ["name", manifest.name, "@opum-ai/tracker"],
    ["bin", manifest.bin, { "opum-tracker": "./dist/bin/opum-tracker.js" }],
    ["engines.node", manifest.engines?.node, ">=22"],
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

  process.stdout.write(`package content OK: ${sorted(files).join(", ")}\n`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main();
