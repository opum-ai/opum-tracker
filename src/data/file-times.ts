/**
 * data/file-times.ts — what the record files look like from outside: name,
 * modification time in nanoseconds, size and file number. No file is opened.
 *
 * Counted are the `.json` files (records and planning.json), workspace.toml and
 * the folders, under `.opum/tasks/` and `.quest/`. Lock and temporary files are
 * not: names that start with a dot, folders called `locks`, the lock folder of
 * planning.json and every other kind of file are left out.
 *
 * Links inside the project are followed. Out of the project four links are
 * followed, because Opum Tasks follows them: the data folder, `tasks/`,
 * `completed/` and a single record file. Behind them only what Opum Tasks reads
 * itself is looked at. Any other link that leads out counts only as the link.
 */
import type { BigIntStats } from "node:fs";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { DATA_DIRECTORIES } from "../domain/data-directory.ts";

export interface FileTime {
  /** Modification time in nanoseconds; 0 for a folder. */
  readonly ns: bigint;
  /** 0 for a folder. */
  readonly size: bigint;
  /** The file number: a replaced file has a new one. */
  readonly file: bigint;
}

export interface FileTimes {
  /** Keyed by the path inside the project, with "/"; folders end in "/". */
  readonly entries: ReadonlyMap<string, FileTime>;
  /** Something vanished during the read, so it equals no other read. */
  readonly vanished: boolean;
}

/** The file system calls used, replaceable so that a test can get in between. */
export interface FileSystem {
  lstat(path: string): Promise<BigIntStats>;
  stat(path: string): Promise<BigIntStats>;
  readdir(path: string): Promise<string[]>;
  realpath(path: string): Promise<string>;
}

const NODE_FILE_SYSTEM: FileSystem = {
  lstat: (path) => lstat(path, { bigint: true }),
  stat: (path) => stat(path, { bigint: true }),
  readdir: (path) => readdir(path),
  realpath: (path) => realpath(path),
};

/** A folder or file that is there and can't be looked at. */
export class FileTimesError extends Error {}

function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? "unknown error";
}

function isGone(error: unknown): boolean {
  const code = codeOf(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

/** `path` is the one inside the project, also for what is behind a link. */
function cannotRead(path: string, error: unknown): FileTimesError {
  const code = codeOf(error);
  return new FileTimesError(
    code === "EACCES" || code === "EPERM"
      ? `Tracker can't read ${path}. Check its permissions.`
      : `Tracker can't read ${path} in this project (${code}).`,
  );
}

function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

function counts(name: string): boolean {
  return name.endsWith(".json") || name === "workspace.toml";
}

function isLeftOut(name: string): boolean {
  return (
    name.startsWith(".") || name === "locks" || name === "planning.json.lock"
  );
}

/** What is looked at in a folder that is outside the project. */
type Shape = "file" | "records" | { readonly [name: string]: Shape };

/** What Opum Tasks reads in its data folder, and no deeper. */
const DATA_FOLDER: Shape = {
  "planning.json": "file",
  "workspace.toml": "file",
  tasks: "records",
  completed: "records",
  drafts: "records",
  questions: "records",
  archive: { tasks: "records" },
};

const RECORD_FOLDERS: ReadonlySet<string> = new Set([
  "tasks",
  "completed",
  "archive/tasks",
  "drafts",
  "questions",
]);

/**
 * One of the four links that are followed out of the project. `inData` is the
 * path inside the data folder, "" for the data folder itself.
 */
function isFollowedOut(inData: string, target: BigIntStats): boolean {
  if (inData === "" || inData === "tasks" || inData === "completed")
    return target.isDirectory();
  const cut = inData.lastIndexOf("/");
  return (
    RECORD_FOLDERS.has(inData.slice(0, cut)) &&
    inData.endsWith(".json") &&
    target.isFile()
  );
}

interface Place {
  /** The path inside the project. */
  readonly key: string;
  /** The path inside the data folder. */
  readonly inData: string;
  /** Behind a link that left the project. */
  readonly outside: boolean;
  readonly shape: Shape;
  /** The folders on the way here, to notice a circle. */
  readonly above: ReadonlySet<string>;
}

export async function readFileTimes(
  root: string,
  io: FileSystem = NODE_FILE_SYSTEM,
): Promise<FileTimes> {
  const entries = new Map<string, FileTime>();
  let vanished = false;

  /** Undefined if it isn't there; every other failure is an error. */
  async function attempt<T>(
    key: string,
    call: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await call();
    } catch (error) {
      if (isGone(error)) return undefined;
      throw cannotRead(key, error);
    }
  }

  const real = await attempt("the project folder", () => io.realpath(root));
  if (real === undefined) return { entries, vanished };

  /** Where a link leads; undefined if it leads nowhere. */
  async function follow(
    key: string,
    path: string,
  ): Promise<{ facts: BigIntStats; inside: boolean } | undefined> {
    const target = await attempt(key, () => io.realpath(path));
    if (target === undefined) return undefined;
    const facts = await attempt(key, () => io.stat(path));
    return facts && { facts, inside: isInside(real as string, target) };
  }

  function note(key: string, facts: BigIntStats): void {
    entries.set(key, {
      ns: facts.mtimeNs,
      size: facts.size,
      file: facts.ino,
    });
  }

  /** `listed` says that a folder's listing named it, so it must be there. */
  async function visit(place: Place, listed: boolean): Promise<void> {
    const { key } = place;
    const path = join(root, key);
    let facts = await attempt(key, () => io.lstat(path));
    if (facts === undefined) {
      if (listed) vanished = true;
      return;
    }
    let outside = place.outside;
    if (facts.isSymbolicLink()) {
      const target = await follow(key, path);
      if (
        target === undefined ||
        (!target.inside && !isFollowedOut(place.inData, target.facts))
      ) {
        note(key, facts);
        return;
      }
      outside ||= !target.inside;
      facts = target.facts;
    }
    if (facts.isDirectory()) {
      // Outside the project, a folder where a file belongs isn't looked into.
      if (!outside || place.shape !== "file")
        await folder({ ...place, outside }, path, facts);
    } else if (counts(key.slice(key.lastIndexOf("/") + 1))) {
      note(key, facts);
    }
  }

  async function folder(
    place: Place,
    path: string,
    facts: BigIntStats,
  ): Promise<void> {
    const { key, inData, outside, shape, above } = place;
    // A folder's own time changes with every lock file, so only its number.
    entries.set(`${key}/`, { ns: 0n, size: 0n, file: facts.ino });
    const identity = `${facts.dev}:${facts.ino}`;
    // A link back to a folder above would go round for ever.
    if (above.has(identity)) return;
    const names = await attempt(key, () => io.readdir(path));
    if (names === undefined) {
      vanished = true;
      return;
    }
    const inside = new Set(above).add(identity);
    const shapeOf = (name: string): Shape | undefined => {
      if (typeof shape === "object") return shape[name];
      return shape === "records" && name.endsWith(".json") ? "file" : undefined;
    };
    await Promise.all(
      names.map(async (name) => {
        const below = shapeOf(name);
        // In the project everything is looked at, outside only what is read.
        if (isLeftOut(name) || (outside && below === undefined)) return;
        await visit(
          {
            key: `${key}/${name}`,
            inData: inData === "" ? name : `${inData}/${name}`,
            outside,
            shape: below ?? "file",
            above: inside,
          },
          true,
        );
      }),
    );
  }

  for (const directory of DATA_DIRECTORIES) {
    // `.opum` may itself be the link to the whole data folder.
    const parts = directory.split("/");
    let outside = false;
    let nowhere = false;
    for (let depth = 1; depth < parts.length && !nowhere; depth += 1) {
      const key = parts.slice(0, depth).join("/");
      const path = join(root, key);
      const facts = await attempt(key, () => io.lstat(path));
      if (!facts?.isSymbolicLink()) continue;
      const target = await follow(key, path);
      if (target === undefined) {
        note(key, facts);
        nowhere = true;
      } else {
        outside ||= !target.inside;
      }
    }
    if (!nowhere)
      await visit(
        {
          key: directory,
          inData: "",
          outside,
          shape: DATA_FOLDER,
          above: new Set(),
        },
        false,
      );
  }
  return { entries, vanished };
}
