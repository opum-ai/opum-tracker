/**
 * The module's own version line (ADR section 14: "It has its own version line").
 * Kept in one place; `test/cli.test.ts` asserts it matches package.json so the
 * two cannot drift silently.
 */
export const VERSION = "1.0.0";
