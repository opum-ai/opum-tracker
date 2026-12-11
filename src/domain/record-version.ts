/**
 * The ONE place the task-record version rule lives.
 *
 * Team-lead, 2026-12-11: the record loader calls `checkRecordVersion(record)`
 * and nothing else knows the rule.
 *
 * Ruling 1 (opum-doc on the operator's behalf, 2026-12-11): "A record with no
 * $schema reads as contract v1. The Tracker fails closed only on a record that
 * declares an unknown schemaVersion or a versioned $schema URI. Validation is
 * structural, against the mirrored Tasks contract."
 *
 * `KNOWN_RECORD_SCHEMA_URIS` is EMPTY today because no record schema URI is
 * published. Any `$schema` carrying a version token (`v2` anywhere: a path
 * segment, `.v2.`, `-v2`, `_v2`, with or without a fragment) fails closed
 * unless the URI is exactly on the known list. There is no v1 exemption. A
 * `$schema` with no version token, or no `$schema` at all, reads as v1. The
 * known list is a parameter of the seam so a test can inject one known URI and
 * prove the accept half.
 */
export const KNOWN_RECORD_SCHEMA_VERSION = 1;
export const KNOWN_RECORD_SCHEMA_URIS: readonly string[] = [];

export type DeclaredVersionSource = "schemaVersion" | "$schema";

/**
 * Matches a `v<digits>` token bounded by non-alphanumerics anywhere in a URI:
 * `/v2`, `.v2.`, `-v2`, `_v2`, `?v2`, `#v2`. It does not match `draft-07`.
 */
const VERSION_TOKEN = /(?:^|[^A-Za-z0-9])v(\d+)(?![A-Za-z0-9])/i;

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
 * `knownSchemaUris` is the injected accept list (empty in production today).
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
  // N1: a non-string $schema is decided here, not by the structural schema.
  if (typeof uri !== "string") {
    throw new UnknownRecordVersionError(describe(uri), "$schema");
  }
  if (knownSchemaUris.includes(uri)) return;

  // Any version token anywhere in the URI fails closed unless the exact URI is
  // on the known list. There is no v1 exemption: the list is empty today, so
  // every versioned URI is unknown. `.test` (not `.exec`) finds a token
  // anywhere, so `/v1/task-v2.json` cannot read as v1.
  if (VERSION_TOKEN.test(uri)) {
    throw new UnknownRecordVersionError(JSON.stringify(uri), "$schema");
  }
}
