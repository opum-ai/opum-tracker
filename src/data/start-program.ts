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
 *   - nothing is started from the node_modules/.bin of a folder above the
 *     start folder;
 *   - without a project, when the start folder is the home folder, lies above
 *     it or is the root of a disk, only what lies directly in the start folder
 *     and in the node_modules/.bin of it and of the folders above is refused;
 *   - a program is started by its full path, never through a shell;
 *   - a Windows command file is only read, to find the Node program behind it;
 *     without one, nothing is started;
 *   - the Node that runs the program is the Node that runs the tracker, on
 *     every system, so the project cannot influence which one is used;
 *   - a program that is not a Node program is started by its full path; on
 *     Windows only an `.exe`;
 *   - a program, a command file on the way or the Node file behind it, whose
 *     real path is in the project or directly in such a node_modules/.bin, or
 *     that a link leads to through one of these, is not started; a linked
 *     folder anywhere in a path counts as such a link, on PATH too;
 *   - the started program gets the same cleaned PATH and
 *     `NoDefaultCurrentDirectoryInExePath=1`.
 */

import { constants } from "node:fs";
import {
  access,
  lstat,
  open,
  readFile,
  readlink,
  realpath,
  stat,
} from "node:fs/promises";
import { homedir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  join,
  parse,
  posix,
  resolve,
  sep,
  win32,
} from "node:path";

/** The environment a lookup reads and a start receives. */
export type StartEnvironment = Record<string, string | undefined>;

/** How one program is started: the full argv and the environment. */
export interface StartPlan {
  readonly argv: readonly [string, ...string[]];
  readonly env: StartEnvironment;
}

export interface StartOptions {
  /** From {@link startRuleProject}: nothing inside it may decide what starts.
   * Null without one, in the home folder, above it or in the root of a disk. */
  readonly project: string | null;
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
async function holdsHome(
  folder: string,
  home: string | undefined,
): Promise<boolean> {
  let realHome: string;
  try {
    realHome = await realpath(home ?? homedir());
  } catch {
    return false;
  }
  return isInside(realHome, folder);
}

function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * The project as the rule for starting programs sees it, and only that rule:
 * never use it for data. Which folder's records are shown is Git's answer
 * (src/data/project-folder.ts).
 *
 * It is the nearest folder, from the start folder's real path upwards, that
 * contains `.git` as a folder or as a file, unless that is the home folder or
 * lies above it. Without one, the start folder is the project; null when the
 * start folder itself is the home folder, lies above it or is the root of a
 * disk. Only the disk is read; git is not started.
 */
export async function startRuleProject(
  startFolder: string,
  home?: string,
): Promise<string | null> {
  let start: string;
  try {
    start = await realpath(startFolder);
  } catch {
    return startFolder;
  }
  let folder = start;
  while (!(await exists(join(folder, ".git")))) {
    const parent = dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  if (
    (await exists(join(folder, ".git"))) &&
    // "/" lies above every home; a Windows drive does not.
    !(process.platform !== "win32" && isDiskRoot(folder)) &&
    !(await holdsHome(folder, home))
  )
    return folder;
  return isDiskRoot(start) || (await holdsHome(start, home))
    ? null
    : startFolder;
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

/**
 * Without a project: the folders whose own programs never start, before their
 * links are resolved. The start folder, its node_modules/.bin and that of every
 * folder above it. With a project the same list counts without the start folder
 * itself, which is then judged as part of the project.
 */
export function foldersRefusedWithoutProject(
  startFolder: string,
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  const rules = platform === "win32" ? win32 : posix;
  const refused = [startFolder];
  let folder = startFolder;
  for (;;) {
    refused.push(rules.join(folder, "node_modules", ".bin"));
    const parent = rules.dirname(folder);
    if (parent === folder) return refused;
    folder = parent;
  }
}

/** More links in a row than this are not followed. */
const MAX_LINK_STEPS = 40;

/** What refuses a path, all folders in the system's own spelling. */
interface Rule {
  readonly project: string | null;
  /** The node_modules/.bin folders that decide nothing. */
  readonly bins: readonly string[];
  /** The start folder when there is no project, else null. */
  readonly direct: string | null;
  readonly platform: NodeJS.Platform;
}

function spelled(path: string, rule: Pick<Rule, "platform">): string {
  return comparable(path, rule.platform === "win32");
}

function inProject(path: string, rule: Rule): boolean {
  return rule.project !== null && isInside(path, rule.project, rule.platform);
}

/**
 * The real path of `path`, taken one step at a time, so that the folder of
 * every link is seen: also of a linked folder in the middle of a path. Null
 * when it cannot be followed, when a link on the way lies in the project or in
 * a refused node_modules/.bin, or when a link that stands for a program lies
 * directly in the start folder (without a project).
 */
async function walk(
  path: string,
  rule: Rule,
  program: boolean,
): Promise<string | null> {
  const separators = sep === "/" ? "/" : /[\\/]/;
  let at = parse(path).root;
  const rest = path.slice(at.length).split(separators);
  let links = 0;
  try {
    while (rest.length > 0) {
      const part = rest.shift() as string;
      if (part === "" || part === ".") continue;
      if (part === "..") {
        at = dirname(at);
        continue;
      }
      const next = join(at, part);
      if (!(await lstat(next)).isSymbolicLink()) {
        at = next;
        continue;
      }
      const target = await readlink(next);
      const holder = await realpath(at);
      links += 1;
      if (links > MAX_LINK_STEPS || inProject(holder, rule)) return null;
      const folder = spelled(holder, rule);
      if (rule.bins.includes(folder)) return null;
      if (program && rest.length === 0 && folder === rule.direct) return null;
      const { root } = parse(target);
      at = resolve(at, root);
      rest.unshift(...target.slice(root.length).split(separators));
    }
    return await realpath(at);
  } catch {
    // A path that cannot be resolved cannot be proven allowed.
    return null;
  }
}

/**
 * Whether a folder on PATH, or a program file, may decide what starts. With a
 * project: false when its real path is the project or inside it, or is in the
 * node_modules/.bin of the start folder or of a folder above it, and when a
 * link on the way lies in one of these. Without one: false when its folder is
 * one of {@link foldersRefusedWithoutProject}, and when a link on the way says
 * so (see {@link walk}). All sides are the system's own spelling of the real
 * path, so a link or another spelling of the same folder (upper or lower case,
 * a Windows short name) still counts.
 */
async function mayStartFrom(
  path: string,
  kind: "folder" | "file",
  options: StartOptions,
): Promise<boolean> {
  let project: string | null;
  let realStart: string;
  try {
    project = options.project === null ? null : await realpath(options.project);
    realStart = await realpath(options.startFolder);
  } catch {
    return false;
  }
  const platform = options.platform ?? process.platform;
  // The folders are spelled by the rules of the disk they are on.
  const listed = foldersRefusedWithoutProject(realStart);
  const refused = await Promise.all(
    listed.slice(1).map((folder) =>
      // Missing: nothing can be started from it.
      realpath(folder).catch(() => folder),
    ),
  );
  const rule: Rule = {
    project,
    bins: refused.map((folder) => spelled(folder, { platform })),
    direct: project === null ? spelled(realStart, { platform }) : null,
    platform,
  };
  const real = await walk(path, rule, kind === "file");
  if (real === null || inProject(real, rule)) return false;
  const holder = spelled(kind === "folder" ? real : dirname(real), rule);
  return holder !== rule.direct && !rule.bins.includes(holder);
}

/** The PATH folders that may count: absolute, and allowed by
 * {@link mayStartFrom}. */
async function allowedPathDirectories(
  env: StartEnvironment,
  options: StartOptions,
): Promise<readonly string[]> {
  const raw = pathValue(env);
  if (raw === undefined) return [];
  const windows = (options.platform ?? process.platform) === "win32";
  const separator = windows ? ";" : delimiter;
  const directories: string[] = [];
  for (const part of raw.split(separator)) {
    const entry = windows ? stripQuotes(part) : part;
    if (entry === "" || entry === ".") continue;
    if (!isAbsoluteFolder(entry, windows)) continue;
    if (!(await mayStartFrom(entry, "folder", options))) continue;
    directories.push(entry);
  }
  return directories;
}

/** The child environment: the given one, with the same cleaned PATH. */
async function startEnvironment(
  env: StartEnvironment,
  options: StartOptions,
): Promise<StartEnvironment> {
  const startEnv: StartEnvironment = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() !== "nodefaultcurrentdirectoryinexepath")
      startEnv[key] = value;
  }
  startEnv.NoDefaultCurrentDirectoryInExePath = "1";
  const windows = (options.platform ?? process.platform) === "win32";
  const separator = windows ? ";" : delimiter;
  const kept = await allowedPathDirectories(env, options);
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

async function isLinkOrFile(path: string): Promise<boolean> {
  try {
    return !(await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isExecutableFile(
  candidate: string,
  windows: boolean,
): Promise<boolean> {
  try {
    if (!(await stat(candidate)).isFile()) return false;
    if (!windows) await access(candidate, constants.X_OK);
    return true;
  } catch (error) {
    // A program from the Windows store is a link that stat cannot follow, yet it starts.
    return (
      windows &&
      (error as NodeJS.ErrnoException).code !== "ENOENT" &&
      (await isLinkOrFile(candidate))
    );
  }
}

/** False when the program found may not start for what is behind its links. */
async function mayStartProgram(
  candidate: string,
  windows: boolean,
  options: StartOptions,
): Promise<boolean> {
  try {
    await realpath(candidate);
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
async function nodeShebang(path: string): Promise<readonly string[] | null> {
  const head = Buffer.alloc(512);
  let length: number;
  try {
    const file = await open(path, "r");
    try {
      length = (await file.read(head, 0, head.length, 0)).bytesRead;
    } finally {
      await file.close();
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
export async function findProgram(
  name: string,
  options: StartOptions,
): Promise<string | null> {
  const windows = (options.platform ?? process.platform) === "win32";
  const env = options.env ?? process.env;
  const suffixes = windows ? suffixesFor(name, env) : [""];
  for (const directory of await allowedPathDirectories(env, options)) {
    for (const suffix of suffixes) {
      const candidate = join(directory, name + suffix);
      if (
        (await isExecutableFile(candidate, windows)) &&
        (await mayStartProgram(candidate, windows, options))
      )
        return candidate;
    }
  }
  return null;
}

/**
 * Whether a program that {@link findProgram} did not find is there all the
 * same: in the node_modules/.bin of the project (without one, of the start
 * folder), or in an absolute PATH folder. Only for saying what is wrong;
 * nothing found here is started.
 */
export async function isRefusedProgram(
  name: string,
  options: StartOptions,
): Promise<boolean> {
  if ((await findProgram(name, options)) !== null) return false;
  const windows = (options.platform ?? process.platform) === "win32";
  const env = options.env ?? process.env;
  const separator = windows ? ";" : delimiter;
  const own = join(
    options.project ?? options.startFolder,
    "node_modules",
    ".bin",
  );
  const folders = (pathValue(env) ?? "")
    .split(separator)
    .map((part) => (windows ? stripQuotes(part) : part))
    .filter((entry) => isAbsoluteFolder(entry, windows));
  const suffixes = windows ? suffixesFor(name, env) : [""];
  for (const folder of [own, ...folders]) {
    for (const suffix of suffixes) {
      if (await isExecutableFile(join(folder, name + suffix), windows))
        return true;
    }
  }
  // In the project's own .bin a file counts also when it cannot be run.
  return exists(join(own, name));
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

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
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

/** The Node program that a command file starts, and every command file on the
 * way to it, the first one included. */
interface NodeEntry {
  readonly entry: string;
  readonly commandFiles: readonly string[];
}

/**
 * Read which Node program a command file starts. npm, pnpm and yarn name it
 * relative to the command file's own folder, and it is resolved from there,
 * never from the current folder. Null when the file names none or the named
 * file does not exist.
 */
async function resolveNodeEntry(
  commandPath: string,
): Promise<NodeEntry | null> {
  let commandFile = commandPath;
  const commandFiles: string[] = [];
  for (let step = 0; step < MAX_COMMAND_FILE_STEPS; step += 1) {
    const folder = dirname(commandFile);
    let body: string;
    try {
      body = await readFile(commandFile, "utf8");
    } catch {
      return null;
    }
    commandFiles.push(commandFile);
    if (/\bnode(?:\.exe)?\b/i.test(body)) {
      const named = namedFile(body, NODE_ENTRY);
      if (named !== null) {
        const entry = join(folder, ...named.split("\\"));
        return (await isFile(entry)) ? { entry, commandFiles } : null;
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
export async function planStart(
  command: string,
  args: readonly string[],
  options: StartOptions,
): Promise<StartPlan> {
  const platform = options.platform ?? process.platform;
  const windows = platform === "win32";
  const env = options.env ?? process.env;
  if (command.includes("/") || command.includes("\\")) {
    throw startRefused(
      `cannot start ${JSON.stringify(command)}: the tracker starts a program only by its name on PATH, never by a path. Nothing was started.`,
    );
  }
  const found = await findProgram(command, options);
  if (found === null) throw executableNotFound(command);
  if (windows && /\.(?:cmd|bat)$/i.test(found)) {
    const named = await resolveNodeEntry(found);
    if (named === null) {
      throw startRefused(
        `cannot start ${found}: it names no Node program, and the tracker never runs a command file through a shell. Nothing was started. Install ${basename(found).replace(/\.(?:cmd|bat)$/i, "")} with npm, or put its .exe on PATH.`,
      );
    }
    for (const file of [...named.commandFiles, named.entry]) {
      if (!(await mayStartFrom(file, "file", options))) {
        throw startRefused(
          `cannot start ${found}: it leads to a file in the project, directly in the start folder, or in the node_modules/.bin of the start folder or of a folder above. Nothing was started.`,
        );
      }
    }
    const node = options.node ?? process.execPath;
    return {
      argv: [node, await realpath(named.entry), ...args],
      env: await startEnvironment(env, options),
    };
  }
  if (windows && !/\.exe$/i.test(found)) {
    throw startRefused(
      `cannot start ${found}: on Windows the tracker starts only a Node program or an .exe. Nothing was started.`,
    );
  }
  // A Node program is started by the tracker's own Node, never by whichever
  // `node` its first line would pick.
  const nodeOptions = windows ? null : await nodeShebang(found);
  if (nodeOptions !== null) {
    const node = options.node ?? process.execPath;
    return {
      argv: [node, ...nodeOptions, await realpath(found), ...args],
      env: await startEnvironment(env, options),
    };
  }
  return { argv: [found, ...args], env: await startEnvironment(env, options) };
}
