/**
 * OTRK-2 / DEC-305 (11) / DEC-317 Q3: where a repository's tracker records
 * live. Mirrors opum-tasks `src/domain/data-directory.ts` at
 * a5cf58b24da1b69309d8a9a0666cc70cac075d15, without the write policy: Opum
 * Tracker reads and never writes.
 *
 *   - `new`:    only `.opum/tasks/` -- the migrated layout.
 *   - `legacy`: only `.quest/` -- not yet migrated; reads keep working.
 *   - `both`:   the legacy directory reappeared beside the new one. Reads take
 *               the new directory and the tracker surfaces the conflict on
 *               stderr; it never silently picks one.
 *   - `none`:   neither -- an uninitialised workspace.
 *
 * Pure on purpose: the filesystem probe lives in the adapter, so the policy is
 * testable without a directory.
 */
export const NEW_DATA_DIRECTORY = ".opum/tasks";
export const LEGACY_DATA_DIRECTORY = ".quest";

export type DataDirectoryKind = "new" | "legacy" | "both" | "none";

export function classifyDataDirectory(presence: {
  readonly hasNew: boolean;
  readonly hasLegacy: boolean;
}): DataDirectoryKind {
  if (presence.hasNew) return presence.hasLegacy ? "both" : "new";
  return presence.hasLegacy ? "legacy" : "none";
}

/**
 * The directory a read uses for a classification. `legacy` resolves to the
 * legacy directory so a not-yet-migrated workspace keeps reading its records;
 * every other kind resolves to the new directory.
 */
export function activeDataDirectory(kind: DataDirectoryKind): string {
  return kind === "legacy" ? LEGACY_DATA_DIRECTORY : NEW_DATA_DIRECTORY;
}

/** Declared data directories, newest first. */
export const DATA_DIRECTORIES = [NEW_DATA_DIRECTORY, LEGACY_DATA_DIRECTORY];

/** What a read prints on stderr (never stdout) when both exist. Byte-identical
 * to opum-tasks' notice, so the two tools say the same thing. */
export const BOTH_PRESENT_READ_NOTICE =
  "Warning: both the legacy .quest/ directory and the new .opum/tasks/ directory exist; reading .opum/tasks/. Reconcile the two by hand.";
