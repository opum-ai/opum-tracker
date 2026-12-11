/**
 * The ONE place the task-record version rule lives.
 *
 * Team-lead, 2026-12-11: the record loader calls `checkRecordVersion(record)`
 * and nothing else knows the rule.
 *
 * Ruling 1, reworded 2026-12-11 (opum-doc on the operator's behalf):
 * "drop the version-token grammar. The rule is the exact-URI allow list ONLY.
 * A record with no $schema reads as v1. A record that declares ANY $schema not
 * on KNOWN_RECORD_SCHEMA_URIS fails closed, naming the URI. ... When Tasks
 * publishes a schema URI, it's added to the list in the same change."
 *
 * `KNOWN_RECORD_SCHEMA_URIS` is EMPTY today because no record schema URI is
 * published, so any declared `$schema` fails closed. The list is a parameter of
 * the seam so a test can inject one known URI and prove the accept half.
 */
export const KNOWN_RECORD_SCHEMA_VERSION = 1;
export const KNOWN_RECORD_SCHEMA_URIS: readonly string[] = [];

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

function describe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Fails closed on a record that declares a version this tracker does not know.
 * `knownSchemaUris` is the injected allow list (empty in production today).
 *
 * - no `$schema` and no `schemaVersion`: contract v1;
 * - `schemaVersion` other than the known number: fail closed;
 * - a non-string `$schema`: fail closed (N1);
 * - a string `$schema` not exactly on the allow list: fail closed, naming it.
 */
export function checkRecordVersion(
  record: unknown,
  knownSchemaUris: readonly string[] = KNOWN_RECORD_SCHEMA_URIS,
): void {
  if (typeof record !== "object" || record === null) return;
  const value = record as Record<string, unknown>;

  const declared = value.schemaVersion;
  if (declared !== undefined && declared !== KNOWN_RECORD_SCHEMA_VERSION) {
    throw new UnknownRecordVersionError(describe(declared), "schemaVersion");
  }

  if (!("$schema" in value)) return;
  const uri = value.$schema;
  if (typeof uri !== "string") {
    throw new UnknownRecordVersionError(describe(uri), "$schema");
  }
  if (knownSchemaUris.includes(uri)) return;
  throw new UnknownRecordVersionError(JSON.stringify(uri), "$schema");
}
