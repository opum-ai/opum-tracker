// OTRK-18: the file times, on real folders made for each test.
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  type FileSystem,
  FileTimesError,
  readFileTimes,
} from "../src/data/file-times.ts";
import { sameFileTimes } from "../src/data/follow.ts";

const made: string[] = [];

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "otrk18-times-"));
  made.push(path);
  return path;
}

function write(root: string, name: string, text = "{}"): void {
  mkdirSync(join(root, name, ".."), { recursive: true });
  writeFileSync(join(root, name), text);
}

function project(): string {
  const root = folder();
  write(root, ".opum/tasks/tasks/DEM-1.json");
  write(root, ".opum/tasks/planning.json");
  write(root, ".opum/tasks/workspace.toml", "");
  return root;
}

afterEach(() => {
  for (const path of made.splice(0))
    rmSync(path, { recursive: true, force: true });
});

const names = async (root: string) =>
  [...(await readFileTimes(root)).entries.keys()].sort();

const nodeFileSystem: FileSystem = {
  lstat: (path) => lstat(path, { bigint: true }),
  stat: (path) => stat(path, { bigint: true }),
  readdir: (path) => readdir(path),
  realpath: (path) => realpath(path),
};

describe("readFileTimes", () => {
  it("lists records, settings and folders, not lock or temporary files", async () => {
    const root = project();
    write(root, ".opum/tasks/tasks/.write.lock");
    write(root, ".opum/tasks/tasks/.lifecycle.journal.json");
    write(root, ".opum/tasks/tasks/DEM-3.json.0f8fad5b.tmp");
    write(root, ".opum/tasks/planning.json.lock/owner.json");
    write(root, ".opum/tasks/locks/DEM-1.json");
    write(root, "package.json");
    expect(await names(root)).toEqual([
      ".opum/tasks/",
      ".opum/tasks/planning.json",
      ".opum/tasks/tasks/",
      ".opum/tasks/tasks/DEM-1.json",
      ".opum/tasks/workspace.toml",
    ]);
  });

  it("lists both record folders, and a new empty folder", async () => {
    const root = project();
    const before = await readFileTimes(root);
    write(root, ".quest/tasks/DEM-2.json");
    mkdirSync(join(root, ".opum/tasks/questions"));
    const after = await names(root);
    expect(after).toContain(".quest/tasks/DEM-2.json");
    expect(after).toContain(".opum/tasks/questions/");
    expect(sameFileTimes(before, await readFileTimes(root))).toBe(false);
  });

  it("gives no files, and no error, without a record folder", async () => {
    expect(await names(folder())).toEqual([]);
  });

  it("stays equal while the locks of a write are there", async () => {
    const root = project();
    const before = await readFileTimes(root);
    write(root, ".opum/tasks/tasks/.write.lock");
    mkdirSync(join(root, ".opum/tasks/planning.json.lock"));
    expect(sameFileTimes(before, await readFileTimes(root))).toBe(true);
  });

  it("notices a replaced file of the same size and time", async () => {
    const root = project();
    const record = join(root, ".opum/tasks/tasks/DEM-1.json");
    const when = new Date("2026-12-01T00:00:00.000Z");
    utimesSync(record, when, when);
    const before = await readFileTimes(root);
    writeFileSync(`${record}.tmp`, "[]");
    utimesSync(`${record}.tmp`, when, when);
    renameSync(`${record}.tmp`, record);
    const after = await readFileTimes(root);
    const key = ".opum/tasks/tasks/DEM-1.json";
    expect(after.entries.get(key)?.ns).toBe(before.entries.get(key)?.ns);
    expect(after.entries.get(key)?.size).toBe(before.entries.get(key)?.size);
    expect(sameFileTimes(before, after)).toBe(false);
  });

  it("gives the time in nanoseconds", async () => {
    const root = project();
    const key = ".opum/tasks/planning.json";
    const facts = lstatSync(join(root, key), { bigint: true });
    expect((await readFileTimes(root)).entries.get(key)).toEqual({
      ns: facts.mtimeNs,
      size: 2n,
      file: facts.ino,
    });
  });

  it("takes a file that vanishes during the read as a difference", async () => {
    const root = project();
    const read = await readFileTimes(root, {
      ...nodeFileSystem,
      lstat: (path) => {
        if (path.endsWith("DEM-1.json")) unlinkSync(path);
        return nodeFileSystem.lstat(path);
      },
    });
    expect(read.vanished).toBe(true);
    expect(sameFileTimes(read, await readFileTimes(root))).toBe(false);
    expect(sameFileTimes(read, read)).toBe(false);
  });

  it("takes a folder that vanishes during the read as a difference", async () => {
    const root = project();
    const read = await readFileTimes(root, {
      ...nodeFileSystem,
      readdir: (path) => {
        if (path.endsWith("tasks") && !path.endsWith(join(".opum", "tasks")))
          rmSync(path, { recursive: true });
        return nodeFileSystem.readdir(path);
      },
    });
    expect(read.vanished).toBe(true);
  });

  // Windows has no such permission, and root may read everything.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "says so when a folder can't be read",
    async () => {
      const root = project();
      const closed = join(root, ".opum/tasks/tasks");
      chmodSync(closed, 0o000);
      try {
        await expect(readFileTimes(root)).rejects.toThrow(
          new FileTimesError(
            "Tracker can't read .opum/tasks/tasks. Check its permissions.",
          ),
        );
      } finally {
        chmodSync(closed, 0o755);
      }
    },
  );

  it("says the same for EPERM, and the code for any other failure", async () => {
    const root = project();
    const failing = (code: string): FileSystem => ({
      ...nodeFileSystem,
      readdir: () => Promise.reject(Object.assign(new Error(code), { code })),
    });
    await expect(readFileTimes(root, failing("EPERM"))).rejects.toThrow(
      new FileTimesError(
        "Tracker can't read .opum/tasks. Check its permissions.",
      ),
    );
    await expect(readFileTimes(root, failing("EIO"))).rejects.toThrow(
      new FileTimesError(
        "Tracker can't read .opum/tasks in this project (EIO).",
      ),
    );
  });

  it("follows a link that stays in the project", async () => {
    const root = folder();
    write(root, "elsewhere/tasks/DEM-1.json");
    symlinkSync(join(root, "elsewhere"), join(root, ".quest"), "junction");
    expect(await names(root)).toContain(".quest/tasks/DEM-1.json");
  });

  /** A change of `record` must show up in the times of the project. */
  async function expectNoticed(root: string, record: string, key: string) {
    const before = await readFileTimes(root);
    expect([...before.entries.keys()]).toContain(key);
    writeFileSync(record, '{"changed":true}');
    expect(sameFileTimes(before, await readFileTimes(root))).toBe(false);
  }

  it("notices a change behind a data folder that is a link out", async () => {
    for (const link of [".quest", ".opum/tasks"]) {
      const root = folder();
      const other = folder();
      write(other, "tasks/DEM-1.json");
      mkdirSync(join(root, link, ".."), { recursive: true });
      symlinkSync(other, join(root, link), "junction");
      await expectNoticed(
        root,
        join(other, "tasks/DEM-1.json"),
        `${link}/tasks/DEM-1.json`,
      );
    }
  });

  it("notices a change behind `.opum` as a link out", async () => {
    const root = folder();
    const other = folder();
    write(other, "tasks/tasks/DEM-1.json");
    symlinkSync(other, join(root, ".opum"), "junction");
    await expectNoticed(
      root,
      join(other, "tasks/tasks/DEM-1.json"),
      ".opum/tasks/tasks/DEM-1.json",
    );
  });

  it("notices a change behind tasks/ and completed/ as links out", async () => {
    for (const name of ["tasks", "completed"]) {
      const root = project();
      const other = folder();
      write(other, "DEM-2.json");
      rmSync(join(root, ".opum/tasks", name), { recursive: true, force: true });
      symlinkSync(other, join(root, ".opum/tasks", name), "junction");
      await expectNoticed(
        root,
        join(other, "DEM-2.json"),
        `.opum/tasks/${name}/DEM-2.json`,
      );
    }
  });

  // Windows needs a permission to link a single file.
  it.skipIf(process.platform === "win32")(
    "notices a change behind a record file that is a link out",
    async () => {
      const root = project();
      const other = folder();
      write(other, "record.json");
      symlinkSync(
        join(other, "record.json"),
        join(root, ".opum/tasks/tasks/DEM-2.json"),
      );
      await expectNoticed(
        root,
        join(other, "record.json"),
        ".opum/tasks/tasks/DEM-2.json",
      );
    },
  );

  /** A folder with 30 folders of 10 folders each. */
  function bigTree(root: string): void {
    for (let a = 0; a < 30; a += 1)
      for (let b = 0; b < 10; b += 1)
        mkdirSync(join(root, `${a}/${b}`), { recursive: true });
  }

  /** The names in the times, and the folders that were listed for them. */
  async function listings(root: string) {
    const listed: string[] = [];
    const times = await readFileTimes(root, {
      ...nodeFileSystem,
      readdir: (path) => {
        listed.push(path);
        return nodeFileSystem.readdir(path);
      },
    });
    return { keys: [...times.entries.keys()].sort(), listed };
  }

  it("looks outside only at what Opum Tasks reads, and no deeper", async () => {
    const root = folder();
    const other = folder();
    bigTree(other);
    bigTree(join(other, "tasks/deep"));
    bigTree(join(other, "tasks/DEM-9.json"));
    write(other, "planning.json");
    write(other, "tasks/DEM-1.json");
    write(other, "archive/tasks/DEM-2.json");
    write(other, "drafts/D-1.json");
    write(other, "questions/Q-1.json");
    write(other, "package.json");
    symlinkSync(other, join(root, ".quest"), "junction");
    const { keys, listed } = await listings(root);
    expect(keys).toEqual([
      ".quest/",
      ".quest/archive/",
      ".quest/archive/tasks/",
      ".quest/archive/tasks/DEM-2.json",
      ".quest/drafts/",
      ".quest/drafts/D-1.json",
      ".quest/planning.json",
      ".quest/questions/",
      ".quest/questions/Q-1.json",
      ".quest/tasks/",
      ".quest/tasks/DEM-1.json",
    ]);
    // The data folder, archive, archive/tasks, tasks, drafts and questions.
    expect(listed).toHaveLength(6);
  });

  it("doesn't walk through any other link that leads out", async () => {
    const root = project();
    const other = folder();
    bigTree(other);
    for (const name of ["big", "drafts", "tasks/big", "tasks/big.json"])
      symlinkSync(other, join(root, ".opum/tasks", name), "junction");
    const { keys, listed } = await listings(root);
    expect(keys).toContain(".opum/tasks/big");
    expect(keys).toContain(".opum/tasks/drafts");
    expect(keys).toContain(".opum/tasks/tasks/big");
    expect(keys).toContain(".opum/tasks/tasks/big.json");
    // The data folder and tasks/.
    expect(listed).toHaveLength(2);
  });

  it("takes a link that leads nowhere as a fact", async () => {
    const root = project();
    symlinkSync(
      join(root, "nothing-here"),
      join(root, ".opum/tasks/completed"),
      "junction",
    );
    expect(await names(root)).toContain(".opum/tasks/completed");
  });

  // Windows gives its own codes for a link to itself.
  it.skipIf(process.platform === "win32")(
    "gives an error for a link that leads in a circle",
    async () => {
      const root = project();
      const circle = join(root, ".opum/tasks/completed");
      symlinkSync(circle, circle);
      await expect(readFileTimes(root)).rejects.toThrow(
        new FileTimesError(
          "Tracker can't read .opum/tasks/completed in this project (ELOOP).",
        ),
      );
    },
  );

  it("ends on a link that leads back to a folder above", async () => {
    const root = project();
    symlinkSync(
      join(root, ".opum/tasks"),
      join(root, ".opum/tasks/tasks/again"),
      "junction",
    );
    expect(await names(root)).toContain(".opum/tasks/tasks/again/");
    expect(await names(root)).not.toContain(
      ".opum/tasks/tasks/again/planning.json",
    );
  });
});
