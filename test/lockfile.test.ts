import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const REGISTRY = "https://registry.npmjs.org/";

type Entry = { resolved?: string; integrity?: string };
type Lock = { packages?: Record<string, Entry> };

const lock: Lock = JSON.parse(
  readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"),
);

/** Names every entry that is not pinned to registry bytes. */
function unpinned({ packages = {} }: Lock): string[] {
  // The "" entry is this project itself; nothing is downloaded for it.
  const entries = Object.entries(packages).filter(([path]) => path !== "");
  if (entries.length === 0) {
    throw new Error("package-lock.json: read no entries");
  }
  return entries.flatMap(([path, { resolved, integrity }]) => [
    ...(integrity ? [] : [`${path}: no integrity`]),
    ...(resolved?.startsWith(REGISTRY)
      ? []
      : [`${path}: address is ${resolved ?? "missing"}`]),
  ]);
}

/** A copy of the real lock with one field of the zod entry changed. */
function changed(change: Entry): Lock {
  const copy = structuredClone(lock);
  Object.assign(copy.packages?.["node_modules/zod"] ?? {}, change);
  return copy;
}

describe("package-lock.json", () => {
  it("pins every downloaded entry to the npm registry with integrity", () => {
    expect(unpinned(lock)).toEqual([]);
  });

  it("names an entry without integrity", () => {
    expect(unpinned(changed({ integrity: "" }))).toEqual([
      "node_modules/zod: no integrity",
    ]);
  });

  it("names an entry with an address outside the registry", () => {
    const resolved = "https://registry.npmjs.org.example.com/zod.tgz";
    expect(unpinned(changed({ resolved }))).toEqual([
      `node_modules/zod: address is ${resolved}`,
    ]);
  });

  it("names an entry without an address", () => {
    expect(unpinned(changed({ resolved: "" }))).toEqual([
      "node_modules/zod: address is ",
    ]);
  });

  it("fails when it read no entries", () => {
    expect(() => unpinned({ packages: { "": {} } })).toThrow("read no entries");
    expect(() => unpinned({})).toThrow("read no entries");
  });
});
