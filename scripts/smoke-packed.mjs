// OTRK-11: copied from opum-core scripts/smoke-packed.mjs at
// 0db8fb93129541519e01c790219f47c0aac1014d; adapted for @opum-ai/tracker.
//
// OCORE-16: the smoke of the PACKED bytes. `npm pack` builds the real tarball,
// it is extracted into an empty directory, and the extracted bin runs under the
// runtime the package declares (Bun; tracker has no build step and ships its
// TypeScript sources). It proves:
//   - the extracted tree is exactly the published set (assertFileList, the same
//     list check-package.mjs asserts from `npm pack --dry-run`);
//   - the strict candidate-tarball reader sees the same files and sizes that
//     `tar` extracted;
//   - every bare import in the shipped sources is a declared runtime dependency
//     (or a node: builtin), and only the allowed dependencies are declared;
//   - the declared dependencies are installed from the repository's own locked
//     install (linked beside the extracted package, never inside it), so an
//     undeclared import fails at run time;
//   - the packed bin exits 0 and prints the manifest version.
//
// Deliberately adapted from core: core's package exists to run under Node with
// no dependencies and scans for Node built-ins via the TypeScript AST. Tracker
// declares zod and runs on Bun, so the scan here is a source-text import check
// against the declared dependency set and the runtime assertion requires Bun.
//
// It publishes nothing and runs no lifecycle script (`--ignore-scripts`).
import { execFile as execFileCallback, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { assertFileList } from "./check-package.mjs";
import { readCandidateTarball } from "./candidate-tarball.mjs";
import { isMain } from "./is-main.mjs";
import { isolateNpmEnv } from "./npm-env.mjs";

const execFile = promisify(execFileCallback);
const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** The runtime dependencies the published package may declare (OTRK-1, OTRK-11). */
export const ALLOWED_DEPENDENCIES = Object.freeze(["zod"]);

/** The one hashbang the packed bin may carry. */
export const ALLOWED_HASHBANG = "#!/usr/bin/env bun";

/** The gate measures Bun; under Node it would measure the wrong runtime. */
export function assertBunRuntime() {
  if (process.versions.bun === undefined)
    throw new Error("the packed smoke must run under Bun, not Node");
}

/** The packed tree's file list, exactly as `npm pack` lays it out. */
export function filesUnder(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else out.push(path);
  }
  return out;
}

/**
 * Every module specifier a shipped TypeScript source imports, textually. The
 * shipped sources use static `import ... from "x"` / `export ... from "x"` and
 * `import("x")` forms; a relative specifier resolves inside the package, a bare
 * one must be a declared runtime dependency or a node: builtin.
 */
export function importSpecifiersOf(source) {
  const found = [];
  const patterns = [
    /\bfrom\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns)
    for (const match of source.matchAll(pattern)) found.push(match[1]);
  return found;
}

/** `node:` builtins and relative paths are allowed; bare specifiers must be declared. */
export function isAllowedSpecifier(specifier, fromFile, packageDir, dependencies) {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const target = resolve(dirname(fromFile), specifier);
    return target === packageDir || target.startsWith(packageDir + sep);
  }
  if (specifier.startsWith("node:")) return true;
  // A bare specifier names a package (or a subpath of one): its first path
  // component, or scope/name pair, must be declared.
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  return Object.hasOwn(dependencies, name);
}

/**
 * Pure scan of an extracted package directory: the declared dependencies are
 * exactly the allowed set, the bin hashbang is Bun, and every import in the
 * shipped sources is relative, a node: builtin, or a declared dependency.
 * Returns the number of source files scanned so a caller can refuse a
 * zero-input pass.
 */
export function scanPackedTree(packageDir) {
  const dir = resolve(packageDir);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const dependencies =
    manifest.dependencies !== null && typeof manifest.dependencies === "object" && !Array.isArray(manifest.dependencies)
      ? manifest.dependencies
      : {};
  for (const name of Object.keys(dependencies))
    if (!ALLOWED_DEPENDENCIES.includes(name))
      throw new Error(`the packed manifest declares the dependency ${JSON.stringify(name)}, which is not an allowed tracker runtime dependency`);
  const bin = readFileSync(join(dir, "bin", "opum-tracker.ts"), "utf8").split("\n")[0].replace(/\r$/, "");
  if (bin !== ALLOWED_HASHBANG)
    throw new Error(`the packed bin's hashbang is ${JSON.stringify(bin)}, expected ${JSON.stringify(ALLOWED_HASHBANG)}`);
  const sources = filesUnder(dir).filter((file) => file.endsWith(".ts"));
  if (sources.length === 0) throw new Error("the packed tree has no TypeScript sources");
  for (const file of sources) {
    const label = relative(dir, file).split(sep).join("/");
    for (const specifier of importSpecifiersOf(readFileSync(file, "utf8")))
      if (!isAllowedSpecifier(specifier, file, dir, dependencies))
        throw new Error(
          `${label}: loads ${JSON.stringify(specifier)}, which is not a relative file inside the package, a node: builtin, or a declared dependency`,
        );
  }
  return sources.length;
}

/**
 * The extracted file list is exactly the published set (the same list
 * check-package.mjs asserts from `npm pack --dry-run`), then the tree is
 * scanned.
 */
export function assertPackedTree(packageDir) {
  const dir = resolve(packageDir);
  assertFileList(
    filesUnder(dir).map((file) => relative(dir, file).split(sep).join("/")),
  );
  return scanPackedTree(dir);
}

/**
 * Make the repository's own locked installs of the declared dependencies
 * resolvable from the extracted package, by symlinking each one into a
 * `node_modules` beside the package directory (never inside it, so the packed
 * tree stays exactly the published set). A missing or version-mismatched
 * install refuses: the smoke must not fetch from the network or silently skip
 * a dependency.
 */
export function linkPackedDependencies(packageDir, sourceNodeModules, manifest) {
  const dependencies =
    manifest.dependencies !== null && typeof manifest.dependencies === "object" && !Array.isArray(manifest.dependencies)
      ? manifest.dependencies
      : {};
  const target = join(resolve(packageDir), "..", "node_modules");
  mkdirSync(target, { recursive: true });
  for (const [name, range] of Object.entries(dependencies)) {
    const installed = join(sourceNodeModules, ...name.split("/"));
    if (!existsSync(installed))
      throw new Error(`the declared dependency ${name} is not installed in ${sourceNodeModules}; run the repository install before this smoke`);
    const installedVersion = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")).version;
    const expected = range.replace(/^[~^=v]/, "");
    if (installedVersion !== expected)
      throw new Error(`the installed ${name} is ${JSON.stringify(installedVersion)}, but the packed manifest declares ${JSON.stringify(range)}; refusing to smoke mismatched bytes`);
    const link = join(target, ...name.split("/"));
    mkdirSync(dirname(link), { recursive: true });
    try {
      lstatSync(link);
    } catch {
      symlinkSync(installed, link, "dir");
    }
  }
  return Object.keys(dependencies).length;
}

/** Run the packed bin under Bun with the extracted package as its cwd. */
export function runPackedBin(packageDir, args) {
  return spawnSync(process.execPath, [join(packageDir, "bin", "opum-tracker.ts"), ...args], {
    cwd: packageDir,
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
    encoding: "utf8",
  });
}

/** The packed bin must exit 0 and print the manifest version. */
export function verifyPackedBin(packageDir, version) {
  const result = runPackedBin(packageDir, ["--version"]);
  if (result.status !== 0)
    throw new Error(
      `the packed bin exited ${result.status}: ${result.stderr || result.error}`,
    );
  if (result.stdout.trim() !== version)
    throw new Error(
      `the packed bin printed ${JSON.stringify(result.stdout.trim())}, expected ${JSON.stringify(version)}`,
    );
}

/**
 * OCORE-56 AC1: the strict candidate-tarball reader must accept the tarball
 * `npm pack` produced from the REAL tree, and see exactly the files `tar`
 * extracted from it, at the sizes it wrote.
 */
export function verifyPackedTarball(tarball, packageDir) {
  const { manifest, entries } = readCandidateTarball(readFileSync(tarball));
  const extracted = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  if (manifest.name !== extracted.name || manifest.version !== extracted.version)
    throw new Error(
      `the strict reader read ${manifest.name}@${manifest.version} from the packed tarball, but the extracted manifest is ${extracted.name}@${extracted.version}`,
    );
  const readerPaths = entries.map((entry) => entry.name).sort();
  const extractedFiles = filesUnder(packageDir);
  const extractedPaths = extractedFiles
    .map((file) => `package/${relative(packageDir, file).split(sep).join("/")}`)
    .sort();
  if (readerPaths.length !== extractedPaths.length || readerPaths.some((path, index) => path !== extractedPaths[index]))
    throw new Error(`the strict reader sees [${readerPaths}], but tar extracted [${extractedPaths}]`);
  const readerSizes = new Map(entries.map((entry) => [entry.name, entry.size]));
  for (const file of extractedFiles) {
    const path = `package/${relative(packageDir, file).split(sep).join("/")}`;
    const actual = statSync(file).size;
    if (readerSizes.get(path) !== actual)
      throw new Error(`the strict reader reads ${readerSizes.get(path)} bytes for ${path}, but tar extracted ${actual} bytes`);
  }
  return entries.length;
}

async function main() {
  assertBunRuntime();
  const work = mkdtempSync(join(tmpdir(), "opum-tracker-smoke-"));
  try {
    const out = join(work, "tarball");
    const extracted = join(work, "extracted");
    mkdirSync(out);
    mkdirSync(extracted);
    const { stdout } = await execFile(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", out],
      { cwd: root, maxBuffer: 8 * 1024 * 1024, env: isolateNpmEnv() },
    );
    const parsed = JSON.parse(stdout);
    const [entry] = Array.isArray(parsed) ? parsed : Object.values(parsed ?? {});
    if (!entry?.filename) throw new Error("npm pack reported no tarball");
    const { stdout: npmOut } = await execFile("npm", ["--version"], { env: isolateNpmEnv() });
    const npmVersion = npmOut.trim();
    await execFile("tar", ["-xzf", join(out, entry.filename), "-C", extracted]);
    const packageDir = join(extracted, "package");

    const readerEntries = verifyPackedTarball(join(out, entry.filename), packageDir);
    const sourceFiles = assertPackedTree(packageDir);
    const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
    const linked = linkPackedDependencies(packageDir, join(root, "node_modules"), manifest);
    verifyPackedBin(packageDir, manifest.version);
    process.stdout.write(
      `packed smoke OK: ${entry.filename}, ${sourceFiles} TS files, ${readerEntries} reader entries, ${linked} dependencies linked, bun ${process.versions.bun}, npm ${npmVersion}, bin printed ${manifest.version}\n`,
    );
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) process.exitCode = await main();
