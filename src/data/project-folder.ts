/**
 * data/project-folder.ts — the one folder the data comes from: the one Git names
 * for the start folder, as Opum Tasks asks for it, so that Tracker shows what
 * Opum Tasks answers there. Name, version, release, records, documents and the
 * watched files all take it from here. The rule for starting programs has a
 * folder of its own (startRuleProject), which plays no part here.
 */
import { lstat, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { COMMANDS } from "./commands.ts";
import { type FileTimes, readFileTimes } from "./file-times.ts";
import type { Runner } from "./run-command.ts";

export type ProjectFolder =
  | { readonly root: string; readonly problem: null }
  | {
      /** The start folder: Git named no other. */
      readonly root: string;
      readonly problem: "no-git" | "no-project" | "timed-out";
    }
  | {
      readonly root: string;
      readonly problem: "refused";
      /** Why nothing was started. */
      readonly reason: string;
    };

/** Asks Git once. When the start folder is the folder it names, the start
 * folder's own spelling is kept. */
export async function findProjectFolder(
  startFolder: string,
  runner: Runner,
  signal?: AbortSignal,
): Promise<ProjectFolder> {
  const answer = await runner.ask(COMMANDS.topLevel(), signal);
  const root = startFolder;
  if (answer.kind === "refused")
    return { root, problem: "refused", reason: answer.reason };
  if (answer.kind === "missing" || answer.kind === "only-in-project")
    return { root, problem: "no-git" };
  if (answer.kind === "timed-out") return { root, problem: "timed-out" };
  const line =
    answer.kind === "ok" ? answer.stdout.replace(/\r?\n$/, "") : undefined;
  if (line === undefined || line === "") return { root, problem: "no-project" };
  const named = resolve(line);
  const same = await Promise.all([realpath(named), realpath(startFolder)]).then(
    ([one, other]) => one === other,
    () => false,
  );
  return { root: same ? startFolder : named, problem: null };
}

/** The folder for the looks and the commands of one start folder. */
export interface FolderSource {
  /** For a look: the last answer. Git is asked only before there is one. */
  readonly forLook: (
    runner: Runner,
    signal?: AbortSignal,
  ) => Promise<ProjectFolder>;
  /** For the commands of a round: asked anew, unless the look before them has
   * just asked. */
  readonly forRound: (
    runner: Runner,
    signal?: AbortSignal,
  ) => Promise<ProjectFolder>;
  /** No round is going to use what a look asked for. */
  readonly forget: () => void;
}

/** Which folders from the start folder upwards have a `.git`. */
async function gitEntries(startFolder: string): Promise<string[]> {
  const found: string[] = [];
  let folder = await realpath(startFolder).catch(() => startFolder);
  for (;;) {
    for (const name of [".git", join(".git", "HEAD")]) {
      const path = join(folder, name);
      await lstat(path).then(
        () => found.push(path),
        () => {},
      );
    }
    const parent = dirname(folder);
    if (parent === folder) return found;
    folder = parent;
  }
}

/** For an answer a look asked for: the entries from before Git was asked, so
 * that a `git init` between the two still shows as a change. */
const listedBefore = new WeakMap<ProjectFolder, readonly string[]>();

export function folderSource(startFolder: string): FolderSource {
  let last: Promise<ProjectFolder> | null = null;
  let unused: Promise<ProjectFolder> | null = null;

  const ask = (runner: Runner, signal?: AbortSignal, forLook = false) => {
    const find = () => findProjectFolder(startFolder, runner, signal);
    const asked = forLook
      ? gitEntries(startFolder).then(async (entries) => {
          const folder = await find();
          listedBefore.set(folder, entries);
          return folder;
        })
      : find();
    last = asked;
    // One that was ended is no answer.
    asked.catch(() => {
      if (last === asked) last = null;
      if (unused === asked) unused = null;
    });
    return asked;
  };

  return {
    forLook: (runner, signal) => {
      if (last !== null) return last;
      unused = ask(runner, signal, true);
      return unused;
    },
    forRound: (runner, signal) => {
      const asked = unused ?? ask(runner, signal);
      unused = null;
      return asked;
    },
    forget: () => {
      unused = null;
    },
  };
}

/**
 * The record files of the folder, and what would make Git name another one: the
 * `.git` entries from the start folder upwards. So a page that is quiet notices
 * a `git init` without any command.
 */
export async function watchedTimes(
  startFolder: string,
  project: ProjectFolder,
  readTimes: (root: string) => Promise<FileTimes> = readFileTimes,
): Promise<FileTimes> {
  const { root } = project;
  const git = listedBefore.get(project) ?? (await gitEntries(startFolder));
  // Once: every later look lists them anew.
  listedBefore.delete(project);
  const times = await readTimes(root);
  const entries = new Map(times.entries);
  const none = { ns: 0n, size: 0n, file: 0n };
  entries.set(`folder:${root}`, none);
  for (const path of git) entries.set(`git:${path}`, none);
  return { entries, vanished: times.vanished };
}
