// OTRK-18, spec test 22 (first part) and the OTRK-16/OTRK-17 points that
// still count: every version in the manifest is pinned exactly, nothing runs
// on install, the package check fails when engines.node is missing, and the
// Node requirement agrees everywhere (engines, .node-version and the README).
import { expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { assertManifest } from "../scripts/check-package.mjs";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
  engines: Record<string, string>;
};

const EXACT = /^\d+\.\d+\.\d+$/;

test("every dependency version is pinned exactly", () => {
  for (const [field, entries] of [
    ["dependencies", manifest.dependencies],
    ["devDependencies", manifest.devDependencies],
  ] as const) {
    expect(Object.keys(entries).length).toBeGreaterThan(0);
    for (const [name, version] of Object.entries(entries)) {
      expect(version, `${field}.${name}`).toMatch(EXACT);
    }
  }
});

test("nothing runs on install: no lifecycle script in the manifest", () => {
  for (const name of ["install", "postinstall", "preinstall", "prepare"]) {
    expect(manifest.scripts[name], name).toBeUndefined();
  }
});

test("engines.node is >=22 and no Bun engine remains", () => {
  expect(manifest.engines.node).toBe(">=22");
  expect(manifest.engines.bun).toBeUndefined();
});

test("the package check fails when engines.node is missing (OTRK-17 AC1)", () => {
  const withoutNode = JSON.parse(JSON.stringify(manifest));
  delete withoutNode.engines.node;
  expect(() => assertManifest(withoutNode)).toThrow(/engines\.node/);
  const withBun = JSON.parse(JSON.stringify(manifest));
  withBun.engines.bun = ">=1.3.14";
  expect(() => assertManifest(withBun)).toThrow(/engines\.bun/);
});

test("the Node requirement agrees everywhere (OTRK-17 AC0)", () => {
  expect(manifest.engines.node).toBe(">=22");
  const nodeVersion = readFileSync(join(root, ".node-version"), "utf8").trim();
  expect(nodeVersion).toBe("22");
  expect(existsSync(join(root, ".bun-version"))).toBe(false);
  const readme = readFileSync(join(root, "README.md"), "utf8");
  expect(readme).toContain("Node 22 or newer");
  expect(readme).not.toContain("Bun");
  const lockfile = JSON.parse(
    readFileSync(join(root, "package-lock.json"), "utf8"),
  ) as { packages: Record<string, { version?: string }> };
  const vitest = lockfile.packages["node_modules/vitest"];
  expect(vitest?.version).toBe("5.1.2");
});
