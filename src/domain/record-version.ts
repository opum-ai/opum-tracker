/**
 * The ONE place the task-record version rule lives.
 *
 * Team-lead, 2026-12-11: the record loader calls `checkRecordVersion(record)`
 * and nothing else knows the rule. The contract wording is still open upstream
 * (opum-doc is ruling on whether a Tasks 1.0.0 record carries `$schema` or
 * `schemaVersion`, and which values); when that ruling lands, this file is the
 * only one that changes.
 *
 * Measured 2026-12-11: no task record in any fleet `.quest/` carries either
 * field. Absent a declaration, a record is treated as the one known version.
 */
export const KNOWN_RECORD_SCHEMA_VERSION = 1;

export type DeclaredVersionSource = "schemaVersion" | "$schema";

export class UnknownRecordVersionError extends Error {
  readonly declared: string;
  readonly source: DeclaredVersionSource;

  constructor(declared: string, source: DeclaredVersionSource) {
    super(
      `unknown task record schema version ${declared}; this tracker understands version ${KNOWN_RECORD_SCHEMA_VERSION}`,
    );
    this.name = "UnknownRecordVersionError";
    this.declared = declared;
    this.source = source;
  }
}

/**
 * Fails closed on a version this tracker does not know. A record may declare
 * its version as `schemaVersion` (a number) or in a `$schema` URI whose final
 * path segment ends in `v<digits>` (for example `task-v1.json`). Anything else
 * -- including both absent -- is the known version.
 */
export function checkRecordVersion(record: unknown): void {
  if (typeof record !== "object" || record === null) return;
  const value = record as Record<string, unknown>;

  const declared = value.schemaVersion;
  if (declared !== undefined && declared !== KNOWN_RECORD_SCHEMA_VERSION) {
    throw new UnknownRecordVersionError(
      JSON.stringify(declared),
      "schemaVersion",
    );
  }

  const uri = value.$schema;
  if (typeof uri === "string") {
    const match = /(?:^|[/-])v(\d+)(?:\.json)?$/i.exec(uri);
    if (match !== null && Number(match[1]) !== KNOWN_RECORD_SCHEMA_VERSION) {
      throw new UnknownRecordVersionError(JSON.stringify(uri), "$schema");
    }
  }
}
