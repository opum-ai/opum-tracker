import { TrackerRecordError } from "../adapters/records/codec.ts";
import {
  KNOWN_RECORD_SCHEMA_URIS,
  KNOWN_RECORD_SCHEMA_VERSION,
  UnknownRecordVersionError,
} from "../domain/record-version.ts";

/** The longest URI the CLI prints before eliding the rest. */
export const MAX_DISPLAYED_URI = 200;

/**
 * Escape every character outside printable ASCII (0x20-0x7E) as a `\u{...}`
 * sequence. JSON.stringify escapes the C0 controls but leaves DEL, the C1
 * controls, U+2028/U+2029 and the bidi overrides through; this does not.
 */
export function escapeNonPrintable(value: string): string {
  let out = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint >= 0x20 && codePoint <= 0x7e) out += character;
    else out += `\\u{${codePoint.toString(16).toUpperCase().padStart(4, "0")}}`;
  }
  return out;
}

/** Cap a URI, saying how many characters were dropped. */
export function boundDisplayedUri(
  uri: string,
  limit: number = MAX_DISPLAYED_URI,
): string {
  if (uri.length <= limit) return uri;
  return `${uri.slice(0, limit)}…(${uri.length - limit} more)`;
}

function declaredUri(declared: string): string {
  try {
    const parsed: unknown = JSON.parse(declared);
    return typeof parsed === "string" ? parsed : declared;
  } catch {
    return declared;
  }
}

/**
 * The allow-list wording the `$schema` failure prints, derived from the list
 * itself so it cannot go stale when the list is populated (OTRK-7 item 6).
 */
export function knownSchemaUriWording(
  knownSchemaUris: readonly string[],
): string {
  return knownSchemaUris.length === 0
    ? "(none known)"
    : `(known: ${knownSchemaUris.join(", ")})`;
}

/**
 * The one line the CLI prints for a failed load. A declared `$schema` URI and a
 * declared `schemaVersion` are bounded and escaped; every other value is
 * escaped but kept whole. A page that ever renders this must HTML-escape it, as
 * the renderer does for every value.
 */
export function formatLoadError(
  error: unknown,
  knownSchemaUris: readonly string[] = KNOWN_RECORD_SCHEMA_URIS,
): string {
  if (error instanceof TrackerRecordError) {
    const file = escapeNonPrintable(error.file);
    const cause = error.cause;
    if (
      cause instanceof UnknownRecordVersionError &&
      cause.source === "$schema"
    ) {
      const uri = escapeNonPrintable(
        boundDisplayedUri(declaredUri(cause.declared)),
      );
      return `${file}: task record $schema "${uri}" is not on this tracker's $schema allow list ${knownSchemaUriWording(knownSchemaUris)}`;
    }
    if (
      cause instanceof UnknownRecordVersionError &&
      cause.source === "schemaVersion"
    ) {
      const value = escapeNonPrintable(
        boundDisplayedUri(declaredUri(cause.declared)),
      );
      return `${file}: task record schemaVersion ${value} is not the known version ${KNOWN_RECORD_SCHEMA_VERSION}`;
    }
    return `${file}: ${escapeNonPrintable(error.message)}`;
  }
  if (error instanceof Error) return escapeNonPrintable(error.message);
  return escapeNonPrintable(String(error));
}
