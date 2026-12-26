/**
 * data/start-program.ts — one lookup and one start plan for every program the
 * tracker starts.
 *
 * Built on `src/ports/process/start-program.ts` of opum-tasks at tag v1.0.1,
 * commit 999fc882c6038be01270723f8015212bbb5cff34, and adapted to the tracker's
 * own rule (ADR 0002 decision 5, design section 2a):
 *
 *   - only absolute PATH folders outside the project count, also when a link
 *     leads into the project;
 *   - started in the root of a disk, no program is started at all;
 *   - nothing is started from the node_modules/.bin of a folder above the
 *     start folder;
 *   - a program is started by its full path, never through a shell;
 *   - a Windows command file is only read, to find the Node program behind it;
 *     without one, nothing is started;
 *   - the Node that runs the program is the Node that runs the tracker, on
 *     every system, so the project cannot influence which one is used;
 *   - a program that is not a Node program is started by its full path; on
 *     Windows only an `.exe`;
 *   - a program, or the Node file behind a command file, whose real path is in
 *     the project or directly in such a node_modules/.bin is not started;
 *   - the started program gets the same cleaned PATH and
 *     `NoDefaultCurrentDirectoryInExePath=1`.
 */

import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, posix, win32 } from "node:path";

/** The environment a lookup reads and a start receives. */
export type StartEnvironment = Record<string, string | undefined>;

/** How one program is started: the full argv and the environment. */
export interface StartPlan {
  readonly argv: readonly [string, ...string[]];
  readonly env: StartEnvironment;
}

/** The tracker always knows its project; a start without one is refused. */
export interface StartOptions {
  /** From {@link projectFolder}: nothing inside it may decide what starts. */
  readonly project: string;
  /** The folder the tracker was started for: the node_modules/.bin of every
   * folder above it decides nothing either. */
  readonly startFolder: string;
  readonly env?: StartEnvironment;
  readonly platform?: NodeJS.Platform;
  /** The Node that runs the tracker. Defaults to the running process's own. */
  readonly node?: string;
}

/**
 * True when `path` is `folder` or lies below it, by the rules of `platform`
 * (Windows ignores case). The one test for "is inside". Both are absolute paths
 * that are already resolved. The root of a disk ends in its separator, so one is
 * added only when it is missing.
 */
export function isInside(
  path: string,
  folder: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const windows = platform === "win32";
  const rules = windows ? win32 : posix;
  const spell = (value: string) => comparable(rules.resolve(value), windows);
  const outer = spell(folder);
  const below = outer.endsWith(rules.sep) ? outer : `${outer}${rules.sep}`;
  const inner = spell(path);
  return inner === outer || inner.startsWith(below);
}

function isDiskRoot(folder: string): boolean {
  return dirname(folder) === folder;
}

/** True when `folder` is the home folder or lies above it. False when the home
 * folder cannot be determined or does not exist. */
function holdsHome(folder: string, home: string | undefined): boolean {
  let realHome: string;
  try {
    realHome = realpathSync.native(home ?? homedir());
  } catch {
    return false;
  }
  return isInside(realHome, folder);
}

/**
 * The project of a start folder is the whole Git repository that holds it: the
 * nearest folder, from the start folder's real path upwards, that contains
 * `.git` as a folder or as a file. Without one, the start folder is the
 * project, and also when that folder is the home folder or lies above it.
 * Only the disk is read; git is not started.
 */
export function projectFolder(startFolder: string, home?: string): string {
  let folder: string;
  try {
    folder = realpathSync.native(startFolder);
  } catch {
    return startFolder;
  }
  while (!existsSync(join(folder, ".git"))) {
    const parent = dirname(folder);
    if (parent === folder) return startFolder;
    folder = parent;
  }
  return holdsHome(folder, home) ? startFolder : folder;
}

/** Only these extensions may be a hit on Windows: an .exe, or a command file
 * that is read for the Node program behind it. */
const WINDOWS_EXTENSIONS = [".EXE", ".CMD", ".BAT"] as const;
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
/** Yarn's global command file names a second command file; more steps than
 * this are not followed. */
const MAX_COMMAND_FILE_STEPS = 3;

function readEnv(env: StartEnvironment, name: string): string | undefined {
  const direct = env[name];
  if (typeof direct === "string") return direct;
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower && typeof env[key] === "string")
      return env[key];
  }
  return undefined;
}

/** PATH under any spelling; PATH itself decides when several spellings are present. */
function pathValue(env: StartEnvironment): string | undefined {
  for (const key of ["PATH", "Path", "path"]) {
    const value = env[key];
    if (typeof value === "string") return value;
  }
  return readEnv(env, "PATH");
}

/** True only for a drive-rooted path (`C:\...`) or a UNC path (`\\server\share...`). */
function isStrictWindowsAbsolute(value: string): boolean {
  return (
    /^[A-Za-z]:[\\/]/.test(value) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(value)
  );
}

function isAbsoluteFolder(entry: string, windows: boolean): boolean {
  if (windows) {
    if (isStrictWindowsAbsolute(entry)) return true;
    return process.platform !== "win32" && posix.isAbsolute(entry);
  }
  return posix.isAbsolute(entry);
}

function stripQuotes(entry: string): string {
  return entry.length >= 2 && entry.startsWith('"') && entry.endsWith('"')
    ? entry.slice(1, -1)
    : entry;
}

/** The same path under both spellings, so Windows compares case-insensitively. */
function comparable(path: string, windows: boolean): string {
  return windows ? path.toLowerCase() : path;
}

/** The real node_modules/.bin of every folder above `folder`, up to the root
 * of the disk. One that does not exist or cannot be resolved is skipped. */
function binFoldersAbove(folder: string): readonly string[] {
  const found: string[] = [];
  for (let below = folder; dirname(below) !== below; below = dirname(below)) {
    try {
      found.push(
        realpathSync.native(join(dirname(below), "node_modules", ".bin")),
      );
    } catch {
      // Missing or not resolvable: nothing can be started from it.
    }
  }
  return found;
}

/**
 * Whether a folder on PATH, or a program file, may decide what starts. False
 * when the start folder is the root of a disk, when its real path is the project
 * or inside it, and when the folder, or the folder that really holds the file, is the node_modules/.bin of a folder above
 * the start folder. All sides are the system's own spelling of the real path,
 * so a link or another spelling of the same folder (upper or lower case, a
 * Windows short name) still counts.
 */
function mayStartFrom(
  path: string,
  kind: "folder" | "file",
  options: StartOptions,
): boolean {
  let realPath: string;
  let realProject: string;
  let realStart: string;
  try {
    realPath = realpathSync.native(path);
    realProject = realpathSync.native(options.project);
    realStart = realpathSync.native(options.startFolder);
  } catch {
    // A path that cannot be resolved cannot be proven allowed.
    return false;
  }
  if (isDiskRoot(realStart)) return false;
  const platform = options.platform ?? process.platform;
  if (isInside(realPath, realProject, platform)) return false;
  const windows = platform === "win32";
  const candidate = comparable(realPath, windows);
  const holder = kind === "folder" ? candidate : dirname(candidate);
  return !binFoldersAbove(realStart).some(
    (bin) => comparable(bin, windows) === holder,
  );
}

/** The PATH folders that may count: absolute, and allowed by
 * {@link mayStartFrom}. */
function allowedPathDirectories(
  env: StartEnvironment,
  options: StartOptions,
): readonly string[] {
  const raw = pathValue(env);
  if (raw === undefined) return [];
  const windows = (options.platform ?? process.platform) === "win32";
  const separator = windows ? ";" : delimiter;
  const directories: string[] = [];
  for (const part of raw.split(separator)) {
    const entry = windows ? stripQuotes(part) : part;
    if (entry === "" || entry === ".") continue;
    if (!isAbsoluteFolder(entry, windows)) continue;
    if (!mayStartFrom(entry, "folder", options)) continue;
    directories.push(entry);
  }
  return directories;
}

/** The child environment: the given one, with the same cleaned PATH. */
function startEnvironment(
  env: StartEnvironment,
  options: StartOptions,
): StartEnvironment {
  const startEnv: StartEnvironment = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() !== "nodefaultcurrentdirectoryinexepath")
      startEnv[key] = value;
  }
  startEnv.NoDefaultCurrentDirectoryInExePath = "1";
  const windows = (options.platform ?? process.platform) === "win32";
  const separator = windows ? ";" : delimiter;
  const kept = allowedPathDirectories(env, options);
  // One PATH only: the cleaned one, under the spelling the lookup read. A
  // second spelling left as it was could be the one the started program reads.
  const names = Object.keys(env).filter((key) => key.toLowerCase() === "path");
  for (const key of names) delete startEnv[key];
  const name =
    ["PATH", "Path", "path"].find((key) => typeof env[key] === "string") ??
    names[0];
  if (name !== undefined) startEnv[name] = kept.join(separator);
  return startEnv;
}

/** PATHEXT in order, narrowed to the extensions the tracker may start. */
function windowsExtensions(env: StartEnvironment): readonly string[] {
  const raw = readEnv(env, "PATHEXT");
  const listed = (raw ?? DEFAULT_PATHEXT)
    .split(";")
    .map((extension) => extension.toUpperCase());
  const narrowed = WINDOWS_EXTENSIONS.filter((extension) =>
    listed.includes(extension),
  );
  return narrowed.length > 0 ? narrowed : WINDOWS_EXTENSIONS;
}

function matchingExtension(
  name: string,
  extensions: readonly string[],
): string | undefined {
  const upper = name.toUpperCase();
  return extensions.find((extension) =>
    upper.endsWith(extension.toUpperCase()),
  );
}

function suffixesFor(name: string, env: StartEnvironment): readonly string[] {
  const extensions = windowsExtensions(env);
  return matchingExtension(name, extensions) === undefined
    ? extensions
    : ["", ...extensions];
}

function isLinkOrFile(path: string): boolean {
  try {
    return !lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isExecutableFile(candidate: string, windows: boolean): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (!windows) accessSync(candidate, constants.X_OK);
    return true;
  } catch (error) {
    // A program from the Windows store is a link that stat cannot follow, yet it starts.
    return (
      windows &&
      (error as NodeJS.ErrnoException).code !== "ENOENT" &&
      isLinkOrFile(candidate)
    );
  }
}

/** False when the program found may not start for what is behind its links. */
function mayStartProgram(
  candidate: string,
  windows: boolean,
  options: StartOptions,
): boolean {
  try {
    realpathSync.native(candidate);
  } catch {
    // The Windows store link cannot be followed; its folder already counted.
    return windows;
  }
  return mayStartFrom(candidate, "file", options);
}

/**
 * Whether the first line of a program names Node: `#!/usr/bin/env node` or a
 * path ending in node. Returns the options written there, or null.
 */
function nodeShebang(path: string): readonly string[] | null {
  const head = Buffer.alloc(512);
  let length: number;
  try {
    const file = openSync(path, "r");
    try {
      length = readSync(file, head, 0, head.length, 0);
    } finally {
      closeSync(file);
    }
  } catch {
    return null;
  }
  const line = head.toString("utf8", 0, length).split("\n")[0] ?? "";
  if (!line.startsWith("#!")) return null;
  const words = line.slice(2).trim().split(/\s+/);
  let interpreter = words.shift() ?? "";
  if (posix.basename(interpreter) === "env") {
    if (words[0] === "-S") words.shift();
    interpreter = words.shift() ?? "";
  }
  return posix.basename(interpreter) === "node" ? words : null;
}

/**
 * Find a program on PATH and return its full path, or null. A program that
 * {@link mayStartFrom} refuses is never a hit. Only absolute PATH folders that
 * it allows are read, so the current folder counts only when it stands on PATH
 * as such an absolute path. On
 * Windows the PATHEXT extensions narrowed to .exe, .cmd and .bat are tried in
 * order, and a name without an extension is never a hit.
 */
export function findProgram(
  name: string,
  options: StartOptions,
): string | null {
  const windows = (options.platform ?? process.platform) === "win32";
  const env = options.env ?? process.env;
  const suffixes = windows ? suffixesFor(name, env) : [""];
  for (const directory of allowedPathDirectories(env, options)) {
    for (const suffix of suffixes) {
      const candidate = join(directory, name + suffix);
      if (
        isExecutableFile(candidate, windows) &&
        mayStartProgram(candidate, windows, options)
      )
        return candidate;
    }
  }
  return null;
}

function executableNotFound(command: string): NodeJS.ErrnoException {
  const error = new Error(
    `Executable not found in $PATH: ${JSON.stringify(command)}`,
  ) as NodeJS.ErrnoException;
  error.code = "ENOENT";
  return error;
}

const START_REFUSED = "START_REFUSED";

function startRefused(message: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = START_REFUSED;
  return error;
}

/** The sentence of a start that planStart refused, which says what to do; null
 * for any other error. */
export function startRefusal(error: unknown): string | null {
  return error instanceof Error &&
    (error as NodeJS.ErrnoException).code === START_REFUSED
    ? error.message
    : null;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The quoted file that `body` starts with all its arguments, relative to the
 * command file's folder. */
function namedFile(body: string, extension: string): string | null {
  const match = new RegExp(
    `"%(?:~dp0|dp0%)\\\\?([^"\\r\\n%]*${extension})"[ \\t]+%\\*`,
    "i",
  ).exec(body);
  return match?.[1] ?? null;
}

const NODE_ENTRY = '(?:\\.(?:c?js|mjs)|(?:^|\\\\)[^"\\r\\n%\\\\.]+)';

/** The Node program that a command file starts, and the command file that names it. */
interface NodeEntry {
  readonly entry: string;
  readonly commandFile: string;
}

/**
 * Read which Node program a command file starts. npm, pnpm and yarn name it
 * relative to the command file's own folder, and it is resolved from there,
 * never from the current folder. Null when the file names none or the named
 * file does not exist.
 */
function resolveNodeEntry(commandPath: string): NodeEntry | null {
  let commandFile = commandPath;
  for (let step = 0; step < MAX_COMMAND_FILE_STEPS; step += 1) {
    const folder = dirname(commandFile);
    let body: string;
    try {
      body = readFileSync(commandFile, "utf8");
    } catch {
      return null;
    }
    if (/\bnode(?:\.exe)?\b/i.test(body)) {
      const named = namedFile(body, NODE_ENTRY);
      if (named !== null) {
        const entry = join(folder, ...named.split("\\"));
        return isFile(entry) ? { entry, commandFile } : null;
      }
    }
    const next = namedFile(body, "\\.(?:cmd|bat)");
    if (next === null) return null;
    commandFile = join(folder, ...next.split("\\"));
  }
  return null;
}

/**
 * Plan one start: the program is found on PATH by {@link findProgram} and
 * started by its full path, never through a shell. A command that is a path
 * is refused; the tracker starts only programs found on PATH. A missing
 * program throws an Error with code `ENOENT`; a command file without a Node
 * program behind it throws an Error with code `START_REFUSED` and nothing is
 * started. The returned env is the given environment (or the process's own)
 * with `NoDefaultCurrentDirectoryInExePath=1` added and the same cleaned
 * PATH the lookup used.
 */
export function planStart(
  command: string,
  args: readonly string[],
  options: StartOptions,
): StartPlan {
  const platform = options.platform ?? process.platform;
  const windows = platform === "win32";
  const env = options.env ?? process.env;
  if (command.includes("/") || command.includes("\\")) {
    throw startRefused(
      `cannot start ${JSON.stringify(command)}: the tracker starts a program only by its name on PATH, never by a path. Nothing was started.`,
    );
  }
  let start = options.startFolder;
  try {
    start = realpathSync.native(start);
  } catch {
    // Not resolvable: the lookup below then finds nothing.
  }
  if (isDiskRoot(start)) {
    throw startRefused(
      `cannot start ${command}: the tracker was started in ${start}, the root of a disk, so it cannot tell the project's own programs from any other. Nothing was started. Start it in a project folder.`,
    );
  }
  const found = findProgram(command, options);
  if (found === null) throw executableNotFound(command);
  if (windows && /\.(?:cmd|bat)$/i.test(found)) {
    const named = resolveNodeEntry(found);
    if (named === null) {
      throw startRefused(
        `cannot start ${found}: it names no Node program, and the tracker never runs a command file through a shell. Nothing was started. Install ${basename(found).replace(/\.(?:cmd|bat)$/i, "")} with npm, or put its .exe on PATH.`,
      );
    }
    if (!mayStartFrom(named.entry, "file", options)) {
      throw startRefused(
        `cannot start ${found}: the Node program it names is in the project or in the node_modules/.bin of a folder above. Nothing was started.`,
      );
    }
    const node = options.node ?? process.execPath;
    return {
      argv: [node, realpathSync.native(named.entry), ...args],
      env: startEnvironment(env, options),
    };
  }
  if (windows && !/\.exe$/i.test(found)) {
    throw startRefused(
      `cannot start ${found}: on Windows the tracker starts only a Node program or an .exe. Nothing was started.`,
    );
  }
  // A Node program is started by the tracker's own Node, never by whichever
  // `node` its first line would pick.
  const nodeOptions = windows ? null : nodeShebang(found);
  if (nodeOptions !== null) {
    const node = options.node ?? process.execPath;
    return {
      argv: [node, ...nodeOptions, realpathSync.native(found), ...args],
      env: startEnvironment(env, options),
    };
  }
  return { argv: [found, ...args], env: startEnvironment(env, options) };
}
