import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * OTRK-5, ruling 3 (opum-doc on the operator's behalf, 2026-12-11):
 * "The newest git tag defines the current release. When package.json's version
 * differs from it, show that as the candidate. With no tag, show 'no release
 * recorded' as a valid empty state (...) Milestones stay the Planner's and do
 * not define a release."
 *
 * This module reads git and package.json only. It writes nothing and does not
 * touch the task-record loader.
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
  /** packageVersion when it differs from tagVersion; otherwise null. */
  readonly candidate: string | null;
}

interface TagRow {
  readonly name: string;
  readonly commit: string;
  readonly at: string;
}

const FIELD_SEPARATOR = "\t";
// An annotated tag's `%(objectname)` is the tag OBJECT, not the commit it
// points at, so the dereferenced `%(*objectname:short)` is the tagged commit
// and is empty for a lightweight tag (AC1: the tagged commit's short SHA).
const TAG_FORMAT =
  "%(refname:short)\t%(objectname:short)\t%(*objectname:short)\t%(creatordate:iso8601-strict)";

/** The newest tag by creation date, or null (no tags, no git, or not a repo). */
function newestTag(root: string): TagRow | null {
  let exitCode: number | null;
  let stdout: string;
  try {
    const result = Bun.spawnSync(
      [
        "git",
        "-C",
        root,
        "for-each-ref",
        "--sort=-creatordate",
        `--format=${TAG_FORMAT}`,
        "refs/tags",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    exitCode = result.exitCode;
    stdout = result.stdout.toString();
  } catch {
    // No git on PATH: there is no tag this tracker can read.
    return null;
  }
  if (exitCode !== 0) return null;
  const line = stdout.split("\n").find((entry) => entry.trim() !== "");
  if (line === undefined) return null;
  const [name, taggedObject, taggedCommit, at] = line.split(FIELD_SEPARATOR);
  if (name === undefined || name === "" || taggedObject === undefined) {
    return null;
  }
  const commit =
    taggedCommit === undefined || taggedCommit === ""
      ? taggedObject
      : taggedCommit;
  return { name, commit, at: at ?? "" };
}

async function readPackageVersion(root: string): Promise<string | null> {
  let raw: string;
  try {
    raw = await readFile(join(root, "package.json"), "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const version = (parsed as Record<string, unknown>).version;
  return typeof version === "string" && version !== "" ? version : null;
}

export async function readCurrentRelease(
  root: string,
): Promise<CurrentRelease> {
  const tag = newestTag(root);
  const packageVersion = await readPackageVersion(root);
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
    candidate,
  };
}
