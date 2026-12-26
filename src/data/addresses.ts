/**
 * data/addresses.ts — takes the address of a remote out of a text that comes
 * from a program, before it is shown. A login can be part of it.
 */
const PLACEHOLDER = "(address removed)";

/** What may not end an address: punctuation of the sentence around it. */
const END = "[^\\s<>\"'`.,;:!?)\\]}]";

/** scheme://..., with or without a login, and file://. */
const WITH_SCHEME = new RegExp(`\\b[a-z][a-z0-9+.-]*://[^\\s<>]*${END}`, "gi");

/** user@host:path. A colon before a space, as in a sentence, is not one. */
const WITH_USER = new RegExp(
  `[^\\s<>"'\`()\\[\\]{},;:=/]+@(?:\\[[0-9a-f:.]+\\]|[a-z0-9._-]+):(?!\\s)[^\\s<>"'\`]*${END}`,
  "gi",
);

/**
 * user@host without a path, when the host has a dot and ends like a name or is
 * four numbers. So a person's @name stays, and so does package@1.0.1.
 */
const HOST_ALONE =
  /[^\s<>"'`()[\]{},;:=/@]+@(?:(?:[a-z0-9_-]+\.)+[a-z][a-z0-9-]*|(?:\d{1,3}\.){3}\d{1,3})(?![a-z0-9_-])/gi;

/** No more than this is looked at: the patterns are not made for long texts. */
const LOOKED_AT = 2_000;

/**
 * The first {@link LOOKED_AT} characters. A word the cut goes through is left
 * out as a whole: its end, with the "@" that marks a login, may be beyond.
 */
function head(text: string): string {
  if (text.length <= LOOKED_AT) return text;
  let end = LOOKED_AT;
  while (end > 0 && !/\s/.test(text.charAt(end))) end -= 1;
  return `${text.slice(0, end)} …`;
}

export function removeAddresses(text: string): string {
  // Schemes first: a login inside one has an "@" of its own.
  return head(text)
    .replace(WITH_SCHEME, PLACEHOLDER)
    .replace(WITH_USER, PLACEHOLDER)
    .replace(HOST_ALONE, PLACEHOLDER);
}
