// No error may show the address of a remote.
import { expect, test } from "vitest";

import { removeAddresses } from "../src/data/addresses.ts";

test.each([
  ["https", "https://git.example.invalid/group/x.git"],
  ["https with a login", "https://user:token@git.example.invalid/x.git"],
  ["ssh", "ssh://git@git.example.invalid:22/group/x.git"],
  ["user@host:path", "git@git.example.invalid:group/x.git"],
  ["user@host:/path", "me@10.0.0.1:/srv/x.git"],
  ["file", "file:///srv/git/x.git"],
  ["user@host alone", "git@git.example.invalid"],
  ["user@address alone", "me@10.0.0.1"],
])("an address is removed: %s", (_name, address) => {
  expect(removeAddresses(`unable to access '${address}': refused`)).toBe(
    "unable to access '(address removed)': refused",
  );
  expect(removeAddresses(`Could not read ${address}.`)).toBe(
    "Could not read (address removed).",
  );
  expect(removeAddresses(address)).toBe("(address removed)");
});

test("several addresses in one text are all removed", () => {
  expect(
    removeAddresses("from https://a.invalid/x to git@b.invalid:y, both"),
  ).toBe("from (address removed) to (address removed), both");
});

test.each([
  "Note: ask @maya: the label DEM-2 is wrong.",
  "Write conflict on DEM-4: run it again @ 10:30.",
  "version 1.0.1 of @opum-ai/tasks: too old",
  "Waiting for @maya and @sam.lee.",
  "Run npm install -g @opum-ai/tasks@1.0.1.",
  "Nobody is at dev@localhost.",
])("a normal sentence stays: %s", (sentence) => {
  expect(removeAddresses(sentence)).toBe(sentence);
});

// Only the first 2,000 characters are looked at.
test.each([
  ["a name and a password", "me:secret@git.example.invalid:x.git"],
  ["user@host:path", "me-secret@git.example.invalid:group/x.git"],
  ["https with a login", "https://me:secret@git.example.invalid/x.git"],
])(
  "an address the first cut goes through shows no login: %s",
  (_n, address) => {
    // The cut falls just before the "@": the login is in front of it.
    const login = address.slice(0, address.indexOf("@"));
    const filler = "word ".repeat(400).slice(0, 2_000 - login.length - 1);
    const text = `${filler} ${address} and more`;
    expect(text.slice(0, 2_000).endsWith(login)).toBe(true);
    const shown = removeAddresses(text);
    expect(shown).not.toContain("secret");
    expect(shown.startsWith("word word")).toBe(true);
  },
);

test.each([40_000, 400_000])(
  "%i characters without a space take little",
  (n) => {
    for (const unit of ["x", "a@", "a.", "a://", "a@b.c:"]) {
      const text = unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
      const began = performance.now();
      removeAddresses(text);
      // Room for a slow machine; without the cut, 40,000 take seconds.
      expect(performance.now() - began, unit).toBeLessThan(500);
    }
  },
);

test("the worst case within what is looked at stays short", () => {
  const units = ["x", "a@", "a.", "a-", "a://", "@a.", "a@b:", "a@b:.", "x@a-"];
  const times = units.map((unit) => {
    const text = unit.repeat(2_000).slice(0, 2_000);
    const began = performance.now();
    removeAddresses(text);
    return { unit, took: performance.now() - began };
  });
  times.sort((a, b) => b.took - a.took);
  const [worst] = times as [{ unit: string; took: number }];
  process.stdout.write(
    `addresses, worst case at 2,000 characters: ${worst.took.toFixed(1)} ms (${worst.unit})\n`,
  );
  expect(worst.took).toBeLessThan(1_000);
});

test("a colon after user@host in a sentence stays", () => {
  expect(removeAddresses("Send it to me@example.invalid: they know.")).toBe(
    "Send it to (address removed): they know.",
  );
});
