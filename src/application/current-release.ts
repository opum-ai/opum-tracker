import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

/**
 * OTRK-5, ruling 3 (opum-doc on the operator's behalf, 2026-12-11):
 * "The newest git tag defines the current release. When package.json's version
 * differs from it, show that as the candidate. With no tag, show 'no release
 * recorded' as a valid empty state (...) Milestones stay the Planner's and do
 * not define a release."
 *
 * This module reads git and package.json only. It writes nothing and does not
 * touch the task-record loader.
 *
 * Git is spawned once, with a fixed argv, from the repository root. It can fail
 * for a reason that is not "there are no tags" (git missing, not a repository,
 * a safe.directory refusal); that prints one stderr line through `warn` instead
 * of silently reading as "No release recorded" (N1).
 */
export interface CurrentRelease {
  /** The newest tag's short name, or null when the repository has none. */
  readonly tag: string | null;
  /** The tag with a leading `v` stripped, or null. */
  readonly tagVersion: string | null;
  /** Short SHA of the tagged commit, or null. */
  readonly commit: string | null;
  /** The tag's creation date (ISO 8601), or null. */
  readonly taggedAt: string | null;
  /** package.json's version, or null when it is absent or unreadable. */
  readonly packageVersion: string | null;
  /** True when package.json exists but could not be read (EACCES, EISDIR...). */
  readonly packageVersionUnreadable: boolean;
  /** packageVersion when it differs from tagVersion; otherwise null. */
  readonly candidate: string | null;
}

export interface ReadCurrentReleaseOptions {
  /** One line per git or package.json failure. Defaults to stderr. */
  readonly warn?: (line: string) => void;
}

interface TagRow {
  readonly name: string;
  readonly commit: string;
  readonly at: string;
}

interface GitResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

type GitOrError = GitResult | { readonly error: string };

const FIELD_SEPARATOR = "\t";
// "Newest" is newest by creatordate ACROSS ALL refs/tags (annotated tags by
// tagger date, lightweight tags by commit date). The commit column dereferences
// an annotated tag: %(objectname) is the tag OBJECT, not the tagged commit
// (B1, AC1).
const TAG_FORMAT =
  "%(refname:short)\t%(if)%(*objectname)%(then)%(*objectname:short)%(else)%(objectname:short)%(end)\t%(creatordate:iso8601-strict)";
const MAX_WARNING = 300;

/** Variables that would redirect git to another repository or object store. */
const REDIRECTING_GIT_VARIABLES = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_COMMON_DIR",
  "GIT_PREFIX",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
]);

/** `GIT_CONFIG_KEY_<n>` / `GIT_CONFIG_VALUE_<n>` are the same redirect by pair. */
const REDIRECTING_GIT_PREFIXES = [
  "GIT_CONFIG_KEY_",
  "GIT_CONFIG_VALUE_",
] as const;

/** Windows: do not look for programs in the current folder. */
const NO_CURRENT_FOLDER = "NoDefaultCurrentDirectoryInExePath";

function isRedirecting(name: string): boolean {
  return (
    REDIRECTING_GIT_VARIABLES.has(name) ||
    REDIRECTING_GIT_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

/**
 * The child environment, built per call so an inherited GIT_DIR or
 * GIT_WORK_TREE cannot override `-C root` (B1). Exported so a test can inject
 * a source environment and prove the strip.
 */
export function gitEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (
      value !== undefined &&
      !isRedirecting(name) &&
      name.toLowerCase() !== NO_CURRENT_FOLDER.toLowerCase()
    ) {
      environment[name] = value;
    }
  }
  environment[NO_CURRENT_FOLDER] = "1";
  // N3: never lazily fetch a missing object, never prompt on a terminal.
  environment.GIT_NO_LAZY_FETCH = "1";
  environment.GIT_TERMINAL_PROMPT = "0";
  return environment;
}

/** A variable under any spelling; the exact spelling wins. */
function variable(source: NodeJS.ProcessEnv, name: string): string | undefined {
  if (source[name] !== undefined) return source[name];
  const key = Object.keys(source).find(
    (other) => other.toUpperCase() === name && source[other] !== undefined,
  );
  return key === undefined ? undefined : source[key];
}

function isProgram(file: string, windows: boolean): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (!windows) accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The full path of git, or null. Programs are started by their full path: only
 * absolute folders of PATH count. On Windows PATHEXT gives the order, and only
 * a real program (.exe or .com) counts, never a command file.
 */
export function findGit(
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const windows = platform === "win32";
  const endings = windows
    ? (variable(source, "PATHEXT") ?? ".COM;.EXE")
        .split(";")
        .filter((ending) => /^\.(?:com|exe)$/i.test(ending))
    : [""];
  for (const entry of (variable(source, "PATH") ?? "").split(
    windows ? ";" : ":",
  )) {
    const folder = windows ? entry.replace(/^"(.*)"$/, "$1") : entry;
    // On Windows a path that starts with one slash depends on the current drive.
    if (!isAbsolute(folder)) continue;
    if (
      process.platform === "win32" &&
      !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(folder)
    )
      continue;
    for (const ending of endings) {
      const file = join(folder, `git${ending}`);
      if (isProgram(file, windows)) return file;
    }
  }
  return null;
}

/** Collapse to one line and cap it, so a warning never spills or floods. */
function oneLine(value: string): string {
  const collapsed = value.replace(/[\r\n\t]+/g, " ").trim();
  return collapsed.length > MAX_WARNING
    ? `${collapsed.slice(0, MAX_WARNING)}…`
    : collapsed;
}

function runGit(root: string, args: readonly string[]): GitOrError {
  const git = findGit();
  if (git === null) return { error: 'Executable not found in $PATH: "git"' };
  try {
    const result = Bun.spawnSync([git, "-C", root, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      env: gitEnvironment(),
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function isGitError(result: GitOrError): result is { readonly error: string } {
  return "error" in result;
}

/** One stderr line for a git call that could not answer (N1). */
function warnGit(
  warn: (line: string) => void,
  what: string,
  result: GitOrError,
): void {
  if (isGitError(result)) {
    warn(
      `Warning: could not run git for ${what}: ${oneLine(result.error)}; showing no release recorded.`,
    );
    return;
  }
  const detail = oneLine(result.stderr);
  warn(
    `Warning: git ${what} failed (exit ${result.exitCode ?? "unknown"})${detail === "" ? "" : `: ${detail}`}; showing no release recorded.`,
  );
}

function sameDirectory(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return resolve(left) === resolve(right);
  }
}

function newestTag(root: string, warn: (line: string) => void): TagRow | null {
  // N2: read only the repository's own tags. A subdirectory would otherwise
  // discover a parent repository and show ITS tags.
  const toplevel = runGit(root, ["rev-parse", "--show-toplevel"]);
  if (isGitError(toplevel) || toplevel.exitCode !== 0) {
    warnGit(warn, "repository discovery", toplevel);
    return null;
  }
  const discovered = toplevel.stdout.trim();
  if (discovered === "" || !sameDirectory(root, discovered)) {
    const where = discovered === "" ? "" : ` (${oneLine(discovered)})`;
    warn(
      `Warning: ${root} is not the root of its git repository${where}; showing no release recorded.`,
    );
    return null;
  }

  const listed = runGit(root, [
    "for-each-ref",
    "--count=1",
    "--sort=-creatordate",
    `--format=${TAG_FORMAT}`,
    "refs/tags",
  ]);
  if (isGitError(listed) || listed.exitCode !== 0) {
    warnGit(warn, "for-each-ref", listed);
    return null;
  }
  const output = listed.stdout;
  const line = output.split("\n").find((entry) => entry.trim() !== "");
  if (line === undefined) return null;
  const [name, commit, at] = line.split(FIELD_SEPARATOR);
  if (name === undefined || name === "" || commit === undefined) return null;
  return { name, commit, at: at ?? "" };
}

interface PackageVersion {
  readonly version: string | null;
  readonly unreadable: boolean;
}

async function readPackageVersion(
  root: string,
  warn: (line: string) => void,
): Promise<PackageVersion> {
  const file = join(root, "package.json");
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { version: null, unreadable: false };
    }
    // N6: the version is optional, so an unreadable file degrades the field
    // instead of failing the whole tracker.
    const message = error instanceof Error ? error.message : String(error);
    warn(
      `Warning: could not read ${file}: ${oneLine(message)}; showing the package version as unreadable.`,
    );
    return { version: null, unreadable: true };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { version: null, unreadable: false };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { version: null, unreadable: false };
  }
  const version = (parsed as Record<string, unknown>).version;
  return {
    version: typeof version === "string" && version !== "" ? version : null,
    unreadable: false,
  };
}

export async function readCurrentRelease(
  root: string,
  options: ReadCurrentReleaseOptions = {},
): Promise<CurrentRelease> {
  const warn = options.warn ?? ((line: string) => console.error(line));
  const tag = newestTag(root, warn);
  const { version: packageVersion, unreadable } = await readPackageVersion(
    root,
    warn,
  );
  const tagVersion = tag === null ? null : tag.name.replace(/^v/i, "");
  const candidate =
    tagVersion !== null &&
    packageVersion !== null &&
    packageVersion !== tagVersion
      ? packageVersion
      : null;
  return {
    tag: tag?.name ?? null,
    tagVersion,
    commit: tag?.commit ?? null,
    taggedAt: tag?.at ?? null,
    packageVersion,
    packageVersionUnreadable: unreadable,
    candidate,
  };
}
