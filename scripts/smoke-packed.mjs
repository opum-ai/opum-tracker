// OTRK-11: copied from opum-core scripts/smoke-packed.mjs at
// 0db8fb93129541519e01c790219f47c0aac1014d; adapted for @opum-ai/tracker.
//
// OCORE-16: the smoke of the PACKED bytes. `npm pack` builds the real tarball,
// it is extracted into an empty directory, and the extracted start file runs
// under a real Node with Bun on PATH; Bun then runs the TypeScript bin (tracker
// has no build step and ships its TypeScript sources). It proves:
//   - the extracted tree is exactly the published set (assertFileList, the same
//     list check-package.mjs asserts from `npm pack --dry-run`);
//   - the strict candidate-tarball reader sees the same files and sizes that
//     `tar` extracted;
//   - the .cjs start file carries `#!/usr/bin/env node` and loads only node:
//     builtins through literal require calls (allowed for that file only); the
//     .ts bin carries `#!/usr/bin/env bun`;
//   - every bare import in the shipped sources is a declared runtime dependency
//     (or a node: builtin), and only the allowed dependencies are declared;
//   - the declared dependencies are installed from the repository's own locked
//     install (linked beside the extracted package, never inside it), so an
//     undeclared import fails at run time;
//   - the packed start file exits 0 and prints the manifest version.
//
// Deliberately adapted from core: core's package exists to run under Node with
// no dependencies. Tracker declares zod and runs on Bun. The import scan is
// still a TypeScript AST walk (the typescript devDependency is installed before
// this script runs; if it cannot be loaded this module throws rather than
// skipping the scan), so side-effect imports, non-literal `import()`/`require()`
// calls and comments/strings are classified the way the parser sees them, not
// by a text pattern. Every dependency field other than `dependencies` must be
// absent or empty, and `dependencies` may name only the allowed set.
//
// It publishes nothing and runs no lifecycle script (`--ignore-scripts`).
import { execFile as execFileCallback, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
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
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { assertFileList } from "./check-package.mjs";
import { readCandidateTarball } from "./candidate-tarball.mjs";
import { isMain } from "./is-main.mjs";
import { isolateNpmEnv } from "./npm-env.mjs";

const execFile = promisify(execFileCallback);
const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** The runtime dependencies the published package may declare (OTRK-1, OTRK-11). */
export const ALLOWED_DEPENDENCIES = Object.freeze(["zod"]);

/** Dependency fields other than `dependencies`; each must be absent or empty. */
const OTHER_DEPENDENCY_FIELDS = Object.freeze([
  "optionalDependencies",
  "peerDependencies",
  "bundledDependencies",
  "bundleDependencies",
]);

/** Names the scan refuses wherever a bare Identifier appears. */
const DENIED_IDENTIFIERS = Object.freeze([
  "require",
  "eval",
  "Function",
  "createRequire",
  "getBuiltinModule",
  "dlopen",
  "_load",
]);

/** The hashbang the packed TypeScript bin may carry. */
export const ALLOWED_HASHBANG = "#!/usr/bin/env bun";

/** The hashbang the packed Node start file must carry. */
export const ALLOWED_NODE_HASHBANG = "#!/usr/bin/env node";

/** The gate measures Bun; under Node it would measure the wrong runtime. */
export function assertBunRuntime() {
  if (process.versions.bun === undefined)
    throw new Error("the packed smoke must run under Bun, not Node");
}

/** The typescript entry point of the repository's own install. */
export function resolveTypescriptPath(projectRoot = root) {
  return createRequire(join(projectRoot, "package.json")).resolve("typescript");
}

/** Refuse a typescript resolved from outside the repository's install. */
export function assertTypescriptUnder(projectRoot, resolvedPath) {
  const prefix = join(resolve(projectRoot), "node_modules") + sep;
  if (!resolve(resolvedPath).startsWith(prefix))
    throw new Error(
      `typescript resolved to ${resolvedPath}, outside ${prefix}; the packed smoke must use the repository's own install`,
    );
  return resolvedPath;
}

function typescriptLoadError(error) {
  return new Error(
    `the packed smoke needs the typescript devDependency from this repository's install, and it could not be loaded: ${error instanceof Error ? error.message : String(error)}. Run the repository install before this check; it must not be skipped.`,
  );
}

let ts;
try {
  ts = (
    await import(
      pathToFileURL(
        assertTypescriptUnder(root, resolveTypescriptPath(root)),
      ).href
    )
  ).default;
} catch (error) {
  throw typescriptLoadError(error);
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
 * Every module specifier a shipped source loads, by a TypeScript AST walk. A
 * parse error is refused. Import/export declarations and `import("x")` /
 * `require("x")` calls with one string literal are classified; a side-effect
 * import (`import "x"`) is an ImportDeclaration with a literal specifier and is
 * captured; a non-literal dynamic `import()` or `require()` call, an `import =`
 * declaration, and any Identifier named require/eval/Function/createRequire/
 * getBuiltinModule/dlopen/_load outside a literal require callee are refused.
 * Comments and string contents are never identifiers, so prose cannot trip it.
 */
export function importSpecifiersOf(source, label = "<source>", options = {}) {
  const allowLiteralRequire = options.allowLiteralRequire === true;
  const file = ts.createSourceFile(
    label,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  if (!Array.isArray(file.parseDiagnostics))
    throw new Error(`${label}: typescript no longer exposes parseDiagnostics; refusing`);
  if (file.parseDiagnostics.length > 0) {
    const position = Math.max(0, file.parseDiagnostics[0].start ?? 0);
    throw new Error(`${label}:${position}: a parse error, so the scan cannot classify the file`);
  }
  const found = [];
  const allowedCallees = new Set();
  const refuse = (node, reason) => {
    throw new Error(`${label}:${Math.max(0, node.getStart(file))}: ${reason}`);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      if (!ts.isStringLiteral(specifier))
        refuse(node, "a module specifier that is not a string literal the scan cannot classify");
      found.push(specifier.text);
    } else if (ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      if (specifier !== undefined) {
        if (!ts.isStringLiteral(specifier))
          refuse(node, "a module specifier that is not a string literal the scan cannot classify");
        found.push(specifier.text);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      refuse(node, "an import = declaration the scan cannot classify");
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const dynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const literalRequire = ts.isIdentifier(callee) && callee.text === "require";
      if (dynamicImport || literalRequire) {
        const [argument, ...extra] = node.arguments;
        if (extra.length > 0 || argument === undefined || !ts.isStringLiteral(argument))
          refuse(
            node,
            `a non-literal ${dynamicImport ? "import" : "require"}( call, which the scan cannot classify`,
          );
        if (literalRequire && !allowLiteralRequire)
          refuse(node, "a require call, which the scan allows only in bin/opum-tracker.cjs");
        found.push(argument.text);
        allowedCallees.add(callee);
      }
    } else if (ts.isIdentifier(node) && !allowedCallees.has(node)) {
      if (DENIED_IDENTIFIERS.includes(node.text))
        refuse(node, `a ${node.text} reference the scan cannot classify`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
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
 * The packed manifest's runtime dependencies, refusing every other dependency
 * field (optional, peer, bundled) and any dependency outside the allowed set.
 */
export function declaredDependencies(manifest) {
  for (const field of OTHER_DEPENDENCY_FIELDS) {
    const value = manifest[field];
    if (value !== undefined && value !== null && typeof value === "object" && Object.keys(value).length > 0)
      throw new Error(`the packed manifest declares ${field}; tracker allows no ${field}`);
    if (value !== undefined && value !== null && typeof value !== "object")
      throw new Error(`the packed manifest's ${field} is not an object; refusing`);
  }
  const raw = manifest.dependencies;
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw))
    throw new Error("the packed manifest's dependencies is not an object; refusing");
  const dependencies = {};
  for (const [name, version] of Object.entries(raw)) {
    if (!ALLOWED_DEPENDENCIES.includes(name))
      throw new Error(`the packed manifest declares the dependency ${JSON.stringify(name)}, which is not an allowed tracker runtime dependency`);
    if (typeof version !== "string")
      throw new Error(`the packed manifest's dependency ${JSON.stringify(name)} version is not a string; refusing`);
    dependencies[name] = version;
  }
  return dependencies;
}

/**
 * Pure scan of an extracted package directory: only the allowed dependencies
 * are declared, the Node start file carries `#!/usr/bin/env node` and loads
 * only node: builtins through literal require calls, the TypeScript bin carries
 * `#!/usr/bin/env bun`, and every import in the shipped sources is relative, a
 * node: builtin, or a declared dependency. Returns the number of source files
 * scanned so a caller can refuse a zero-input pass.
 */
export function scanPackedTree(packageDir) {
  const dir = resolve(packageDir);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const dependencies = declaredDependencies(manifest);
  const tsBin = readFileSync(join(dir, "bin", "opum-tracker.ts"), "utf8").split("\n")[0].replace(/\r$/, "");
  if (tsBin !== ALLOWED_HASHBANG)
    throw new Error(`bin/opum-tracker.ts's hashbang is ${JSON.stringify(tsBin)}, expected ${JSON.stringify(ALLOWED_HASHBANG)}`);
  const nodeBin = readFileSync(join(dir, "bin", "opum-tracker.cjs"), "utf8").split("\n")[0].replace(/\r$/, "");
  if (nodeBin !== ALLOWED_NODE_HASHBANG)
    throw new Error(`bin/opum-tracker.cjs's hashbang is ${JSON.stringify(nodeBin)}, expected ${JSON.stringify(ALLOWED_NODE_HASHBANG)}`);
  const sources = filesUnder(dir).filter((file) => /\.(c|m)?[jt]sx?$/.test(file));
  if (sources.length === 0) throw new Error("the packed tree has no source files");
  for (const file of sources) {
    const label = relative(dir, file).split(sep).join("/");
    const nodeStartFile = label === "bin/opum-tracker.cjs";
    for (const specifier of importSpecifiersOf(readFileSync(file, "utf8"), label, {
      allowLiteralRequire: nodeStartFile,
    })) {
      if (nodeStartFile) {
        if (!specifier.startsWith("node:"))
          throw new Error(
            `${label}: loads ${JSON.stringify(specifier)}, but the Node start file may load only node: builtins`,
          );
      } else if (!isAllowedSpecifier(specifier, file, dir, dependencies)) {
        throw new Error(
          `${label}: loads ${JSON.stringify(specifier)}, which is not a relative file inside the package, a node: builtin, or a declared dependency`,
        );
      }
    }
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
  const dependencies = declaredDependencies(manifest);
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

/** Resolve a real Node executable from PATH (never Bun's process.execPath). */
export function resolveNodeExecutable(env = process.env) {
  let pathValue = "";
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path" && typeof env[key] === "string") {
      pathValue = env[key];
      break;
    }
  }
  const names = process.platform === "win32" ? ["node.exe"] : ["node"];
  for (const entry of pathValue.split(delimiter)) {
    if (!entry || !isAbsolute(entry)) continue;
    for (const name of names) {
      const candidate = join(entry, name);
      if (!existsSync(candidate)) continue;
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // Keep looking.
      }
    }
  }
  return null;
}

/**
 * Run the packed start file under a real Node with the extracted package as
 * its cwd and Bun's directory on PATH, so the start file finds Bun and starts
 * the TypeScript bin.
 */
export function runPackedBin(packageDir, args) {
  const node = resolveNodeExecutable(process.env);
  if (node === null)
    throw new Error(
      "the packed smoke needs a real Node executable on PATH to run the packed start file",
    );
  const bunDir = dirname(process.execPath);
  const env = { ...process.env };
  let sourcePath = "";
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path") {
      if (typeof env[key] === "string") sourcePath = env[key];
      delete env[key];
    }
  }
  env.PATH = [bunDir, sourcePath].filter((entry) => entry !== "").join(delimiter);
  return spawnSync(
    node,
    [join(packageDir, "bin", "opum-tracker.cjs"), ...args],
    {
      cwd: packageDir,
      env,
      encoding: "utf8",
    },
  );
}

/** The packed start file must exit 0 and print the manifest version. */
export function verifyPackedBin(packageDir, version) {
  const result = runPackedBin(packageDir, ["--version"]);
  if (result.error)
    throw new Error(
      `the packed start file could not run: ${result.error.message}`,
    );
  if (result.status !== 0)
    throw new Error(
      `the packed start file exited ${result.status}: ${result.stderr || result.error}`,
    );
  if (result.stdout.trim() !== version)
    throw new Error(
      `the packed start file printed ${JSON.stringify(result.stdout.trim())}, expected ${JSON.stringify(version)}`,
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
      `packed smoke OK: ${entry.filename}, ${sourceFiles} source files, ${readerEntries} reader entries, ${linked} dependencies linked, bun ${process.versions.bun}, npm ${npmVersion}, node start file printed ${manifest.version}\n`,
    );
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) process.exitCode = await main();
