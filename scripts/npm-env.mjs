// OTRK-11: copied from opum-core scripts/npm-env.mjs at 0db8fb93129541519e01c790219f47c0aac1014d; adapted for @opum-ai/tracker.
// OCORE-32: every npm the release tooling spawns is given a private cache under
// the OS temp directory and has the update notifier off, so no invocation
// writes the host's ~/.npm (npm writes ~/.npm/_logs on every call). A fresh
// cache directory per call keeps two concurrent spawns from contending for one
// npm cache lock.
//
// The tracker CLI itself spawns no npm (it reads task records and serves the
// read-only page), so there is no product-side spawn to exempt.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Returns a copy of `base` (the caller's environment, process.env by default)
 * with `npm_config_cache` pointed at a fresh directory under the OS temp
 * directory and `npm_config_update_notifier` set to "false". Any inherited
 * casing variant of those two keys is dropped first, so an `NPM_CONFIG_CACHE`
 * in the parent environment cannot compete with the value set here.
 */
export function isolateNpmEnv(base = process.env) {
  const env = { ...base };
  for (const key of Object.keys(env)) {
    const lowered = key.toLowerCase();
    if (
      lowered === "npm_config_cache" ||
      lowered === "npm_config_update_notifier"
    )
      delete env[key];
  }
  env.npm_config_cache = mkdtempSync(join(tmpdir(), "opum-npm-cache-"));
  env.npm_config_update_notifier = "false";
  return env;
}
