// OTRK-11: copied from opum-core scripts/prepare-release-manifest.mjs at
// 0db8fb93129541519e01c790219f47c0aac1014d; adapted for @opum-ai/tracker.
//
// OCORE-17: the release package job's one edit to package.json. dev keeps
// `"private": true` (the dev publish guard) so nothing can be published from
// it; the release workflow removes that key and sets the release version in
// ITS OWN CHECKOUT before `npm pack`, never in a commit. The version grammar is
// closed: a 1.0.0 stable or a 1.0.0-rc.N candidate, so a stray string cannot
// reach npm.
//
// Tracker carries its version line in src/version.ts too (`opum tracker
// --version` prints VERSION, and test/cli.test.ts asserts it equals
// package.json). The release copy therefore sets both in the same place, so
// the packed 1.0.0 package prints 1.0.0 and the copy stays internally
// consistent. A source file that does not carry the expected line refuses
// rather than silently keeping the old version.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isMain } from "./is-main.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

export const RELEASE_VERSION = /^1\.0\.0(-rc\.[1-9][0-9]*)?$/;

export function prepareReleaseManifest(manifest, version) {
  if (typeof version !== "string" || !RELEASE_VERSION.test(version))
    throw new Error(
      `${JSON.stringify(version)} is not 1.0.0 or 1.0.0-rc.N (N a positive integer, no leading zero)`,
    );
  const { private: _guard, ...rest } = manifest;
  return { ...rest, version };
}

/** The tracker version line in src/version.ts, set to the release version. */
export function prepareVersionSource(source, version) {
  if (typeof version !== "string" || !RELEASE_VERSION.test(version))
    throw new Error(
      `${JSON.stringify(version)} is not 1.0.0 or 1.0.0-rc.N (N a positive integer, no leading zero)`,
    );
  const line = /^export const VERSION = "[^"]*";$/m;
  if (!line.test(source))
    throw new Error(
      "src/version.ts carries no `export const VERSION = \"...\";` line; refusing to leave the release copy with a different version than package.json",
    );
  return source.replace(line, `export const VERSION = "${version}";`);
}

if (isMain(import.meta.url)) {
  const manifestPath = join(root, "package.json");
  const versionPath = join(root, "src", "version.ts");
  const next = prepareReleaseManifest(
    JSON.parse(readFileSync(manifestPath, "utf8")),
    process.argv[2],
  );
  writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`);
  writeFileSync(
    versionPath,
    prepareVersionSource(readFileSync(versionPath, "utf8"), process.argv[2]),
  );
  process.stdout.write(
    `release copy prepared: version ${next.version}, no private key, src/version.ts set to ${next.version}\n`,
  );
}
