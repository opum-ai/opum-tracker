// OTRK-13: the reservation stub packer, copied from opum-core's OCORE-2 test
// and adapted for @opum-ai/tracker.
import { expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  LAUNCHER_NOTICE,
  assertFileList,
  pack,
  readStub,
  STUB_DIRECTORIES,
  type Stub,
} from "../scripts/pack-first-publication-stubs.mjs";

/**
 * DEC-325 option A / OTRK-13: the packer must refuse a stub that carries a
 * lifecycle `scripts` hook, a dependency, or a file the reservation does not
 * name, so the hash it prints describes the reviewed bytes and nothing else.
 * The control cases below go RED on purpose; the committed stub must stay
 * GREEN, and each refusal is proved beside that clean control.
 */

/** Writes one fixture stub root and returns it. */
async function fixtureRoot(
  directory: string,
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "opum-tracker-stub-fixture-"));
  await mkdir(join(root, directory, "bin"), { recursive: true });
  for (const [name, contents] of Object.entries(files))
    await writeFile(join(root, directory, name), contents);
  return root;
}

const LAUNCHER_MANIFEST = JSON.stringify({
  name: "@opum-ai/tracker",
  version: "0.0.0",
  bin: { "opum-tracker": "./bin/opum-tracker.cjs" },
});

const BIN = "#!/usr/bin/env node\nprocess.exit(1);\n";

test("the committed stub passes the reservation checks and packs to exactly its expected files", async () => {
  const destination = await mkdtemp(join(tmpdir(), "opum-tracker-stub-green-"));
  try {
    for (const directory of STUB_DIRECTORIES) {
      const stub = await readStub(directory);
      const packed = await pack(stub, destination);
      expect([...packed.files].sort()).toEqual([...stub.expectedFiles].sort());
      expect(packed.integrity.startsWith("sha512-")).toBe(true);
    }
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
}, 180_000);

test("the committed stub bins print the reservation notice and exit 1", () => {
  for (const directory of STUB_DIRECTORIES) {
    const result = spawnSync(
      process.execPath,
      [
        join(
          import.meta.dirname,
          "..",
          "release",
          "first-publication",
          "stubs",
          directory,
          "bin",
          "opum-tracker.cjs",
        ),
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(LAUNCHER_NOTICE);
  }
});

test("the ruled notice is carried verbatim by the manifest, bin, packer and runbook", async () => {
  const NOTICE = "not released yet; Opum Tracker ships with Opum 1.0.0";
  const repo = join(import.meta.dirname, "..");
  expect(LAUNCHER_NOTICE).toBe(NOTICE);
  const manifest = JSON.parse(
    await readFile(
      join(repo, "release/first-publication/stubs/tracker/package.json"),
      "utf8",
    ),
  );
  expect(manifest.description).toBe(
    "Reserved name. Not released yet; Opum Tracker ships with Opum 1.0.0.",
  );
  const readme = await readFile(
    join(repo, "release/first-publication/stubs/tracker/README.md"),
    "utf8",
  );
  expect(readme).toContain(
    "Not released yet; Opum Tracker ships with Opum 1.0.0.",
  );
  expect(readme).not.toContain("npm install -g @opum-ai/tracker");
  const runbook = await readFile(
    join(
      repo,
      "docs/runbooks/first-publication-stubs-for-the-opum-tracker-npm-name.md",
    ),
    "utf8",
  );
  expect(runbook).toContain(`'${NOTICE}'`);
  expect(runbook).not.toContain("not released yet; install @opum-ai/tracker");
});

test("a stub declaring a lifecycle script is refused, while the committed stub is accepted in the same run", async () => {
  await expect(readStub("tracker")).resolves.toMatchObject({
    name: "@opum-ai/tracker",
    version: "0.0.0",
  });
  const root = await fixtureRoot("tracker", {
    "package.json": JSON.stringify({
      ...JSON.parse(LAUNCHER_MANIFEST),
      scripts: { postinstall: "echo not-a-stub" },
    }),
    "README.md": "# fixture\n",
    "bin/opum-tracker.cjs": BIN,
  });
  try {
    await expect(readStub("tracker", { stubRoot: root })).rejects.toThrow(
      /scripts must be absent/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an empty scripts object is refused too: the key itself is the defect", async () => {
  const root = await fixtureRoot("tracker", {
    "package.json": JSON.stringify({
      ...JSON.parse(LAUNCHER_MANIFEST),
      scripts: {},
    }),
    "README.md": "# fixture\n",
    "bin/opum-tracker.cjs": BIN,
  });
  try {
    await expect(readStub("tracker", { stubRoot: root })).rejects.toThrow(
      /scripts must be absent/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a dependency is refused: a reservation may pull no other package in", async () => {
  const root = await fixtureRoot("tracker", {
    "package.json": JSON.stringify({
      ...JSON.parse(LAUNCHER_MANIFEST),
      dependencies: { zod: "4.4.3" },
    }),
    "README.md": "# fixture\n",
    "bin/opum-tracker.cjs": BIN,
  });
  try {
    await expect(readStub("tracker", { stubRoot: root })).rejects.toThrow(
      /dependencies must be absent/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an optional dependency is refused the same way", async () => {
  const root = await fixtureRoot("tracker", {
    "package.json": JSON.stringify({
      ...JSON.parse(LAUNCHER_MANIFEST),
      optionalDependencies: { "@opum-ai/tracker-linux-x64": "0.0.0" },
    }),
    "README.md": "# fixture\n",
    "bin/opum-tracker.cjs": BIN,
  });
  try {
    await expect(readStub("tracker", { stubRoot: root })).rejects.toThrow(
      /optionalDependencies must be absent/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stub carrying an extra file is refused when it is packed", async () => {
  const root = await fixtureRoot("tracker", {
    "package.json": LAUNCHER_MANIFEST,
    "README.md": "# fixture\n",
    "bin/opum-tracker.cjs": BIN,
    "extra.txt": "must not ship\n",
  });
  const destination = await mkdtemp(join(tmpdir(), "opum-tracker-stub-red-"));
  try {
    const stub = await readStub("tracker", { stubRoot: root });
    await expect(pack(stub, destination)).rejects.toThrow(/expected exactly/);
  } finally {
    await rm(destination, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

test("a directory outside the release-set table is refused", async () => {
  const root = await fixtureRoot("tracker-linux-x64", {
    "package.json": JSON.stringify({
      name: "@opum-ai/tracker-linux-x64",
      version: "0.0.0",
    }),
    "README.md": "# fixture\n",
  });
  try {
    await expect(
      readStub("tracker-linux-x64", { stubRoot: root }),
    ).rejects.toThrow(/not in STUBS/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the file-list assertion names the file it did not expect", () => {
  const stub: Stub = {
    directory: "tracker",
    path: "/fixture",
    name: "@opum-ai/tracker",
    version: "0.0.0",
    notice: "not released yet",
    expectedFiles: ["README.md", "bin/opum-tracker.cjs", "package.json"],
  };
  expect(() =>
    assertFileList(stub, [
      "README.md",
      "bin/opum-tracker.cjs",
      "package.json",
      "extra.txt",
    ]),
  ).toThrow(/extra\.txt/);
});

test("a stub naming another package, a wrong version, or a missing bin is refused", async () => {
  const cases: Array<[string, Record<string, string>, RegExp]> = [
    [
      "wrong name",
      {
        "package.json": JSON.stringify({
          ...JSON.parse(LAUNCHER_MANIFEST),
          name: "@opum-ai/core",
        }),
        "README.md": "# fixture\n",
        "bin/opum-tracker.cjs": BIN,
      },
      /expected "@opum-ai\/tracker"/,
    ],
    [
      "wrong version",
      {
        "package.json": JSON.stringify({
          ...JSON.parse(LAUNCHER_MANIFEST),
          version: "1.0.0",
        }),
        "README.md": "# fixture\n",
        "bin/opum-tracker.cjs": BIN,
      },
      /version is "1\.0\.0"/,
    ],
    [
      "no bin declared",
      {
        "package.json": JSON.stringify({
          name: "@opum-ai/tracker",
          version: "0.0.0",
        }),
        "README.md": "# fixture\n",
      },
      /no opum-tracker bin is declared/,
    ],
    [
      "declared bin file missing",
      {
        "package.json": LAUNCHER_MANIFEST,
        "README.md": "# fixture\n",
      },
      /declared bin .* does not exist/,
    ],
  ];
  for (const [_label, files, pattern] of cases) {
    const root = await fixtureRoot("tracker", files);
    try {
      await expect(readStub("tracker", { stubRoot: root })).rejects.toThrow(
        pattern,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});
