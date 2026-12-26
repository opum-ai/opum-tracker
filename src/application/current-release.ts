import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * OTRK-5, ruling 3 (opum-doc on the operator's behalf, 2026-12-11):
 * "The newest git tag defines the current release. When package.json's version
 * differs from it, show that as the candidate. With no tag, show 'no release
 * recorded' as a valid empty state (...) Milestones stay the Planner's and do
 * not define a release."
 *
 * This module puts the release together from a tag listing and package.json.
 * It starts no program: the listing is asked for through the runner
 * (src/data/read-once.ts). It writes nothing.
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

export interface ReleaseFromOptions {
  /** One line per package.json failure. Defaults to stderr. */
  readonly warn?: (line: string) => void;
}

interface TagRow {
  readonly name: string;
  readonly commit: string;
  readonly at: string;
}

const FIELD_SEPARATOR = "\t";
// "Newest" is newest by creatordate ACROSS ALL refs/tags (annotated tags by
// tagger date, lightweight tags by commit date). The commit column dereferences
// an annotated tag: %(objectname) is the tag OBJECT, not the tagged commit
// (B1, AC1).
export const TAG_FORMAT =
  "%(refname:short)\t%(if)%(*objectname)%(then)%(*objectname:short)%(else)%(objectname:short)%(end)\t%(creatordate:iso8601-strict)";
const MAX_WARNING = 300;

/** Collapse to one line and cap it, so a warning never spills or floods. */
function oneLine(value: string): string {
  const collapsed = value.replace(/[\r\n\t]+/g, " ").trim();
  return collapsed.length > MAX_WARNING
    ? `${collapsed.slice(0, MAX_WARNING)}…`
    : collapsed;
}

/** The first line of the tag listing in {@link TAG_FORMAT}, or null. */
function parseTag(output: string): TagRow | null {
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

/** The current release from a tag listing that was already asked for. */
export async function releaseFrom(
  root: string,
  tagOutput: string,
  options: ReleaseFromOptions = {},
): Promise<CurrentRelease> {
  const warn = options.warn ?? ((line: string) => console.error(line));
  const tag = parseTag(tagOutput);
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
