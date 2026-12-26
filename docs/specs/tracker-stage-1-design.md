---
# yaml-language-server: $schema=../../.lore/schemas/spec.schema.json
type: Spec
title: "Opum Tracker stage 1: technical design"
summary: Processes, starting programs, data flow, addresses, page, folders and steps of stage 1.
status: stable
generated:
  by: lore/0.15.1
  at: 2026-12-26T05:55:05.374Z
---


# Opum Tracker stage 1: technical design

Approved on 26 December 2026. Tracked as OTRK-18. It belongs to the [spec of stage 1](tracker-stage-1.md). The decision behind it: [ADR 0002](../adr/0002-build-on-node-and-react-and-read-through-commands.md).

Marks: **[M]** measured, **[P]** proposed.

## 1. In short

One small Node program answers the browser and asks Opum Tasks, Opum Context and Git. The page is React, built in advance. There's no database and no second set of rules.

```
browser ── GET /api/… ──> opum-tracker (Node) ── runs ──> opum-tasks, opum-context, git
        <── "changed" ───       │
                                └── compares file times once a second
```

## 2. Processes

- **One lasting process,** `opum-tracker`. Everything else is a command that starts, answers and ends.
- **At most six commands at once,** each with a time limit of 10 seconds. The same question is never asked twice at the same time.
- **Commands are found on PATH:** `opum-tasks`, otherwise `quest`; `opum-context`, otherwise `lore`. No bundled copy, because the installed one writes the records and so knows their format. Section 2a says how.
- **Nobody is watching:** without an open page there are no looks and no commands.

## 2a. Which program is started

Tracker brings its own rule for this, without a new dependency. It builds on `start-program.ts` from Opum Tasks.

| Case | What Tracker does |
|---|---|
| Folders of PATH | Only absolute folders outside the project count, also when a link leads into the project |
| Starting | By the full path, never through a shell |
| A Windows `.cmd` file | Is only read, to find the Node program behind it. Without one, nothing is started. |
| Which Node runs the program | The Node that runs Tracker, so the project can't influence which one is used |
| A program that isn't a Node program | Started by its full path; on Windows only an `.exe` |
| What the program gets | The same cleaned PATH |

**Which folder's records are shown:** Tracker shows what Opum Tasks answers in the start folder, always. It takes the folder Git names there (`git rev-parse --show-toplevel`), once per round, and name, version, release, tasks, documents and the watched files all come from that folder. If Git names none, Tracker says that this isn't a Git project.

**For starting programs only, the project** is the nearest folder upwards that contains `.git`, as a folder or a file, and is neither the home folder nor above it, found only by looking at the disk. Nothing inside it is started. Without one, the start folder counts as the project, except as below.

**Folders above:** `node_modules/.bin` of every folder above the start folder doesn't count either. The folder above itself does.

**Started in the home folder or above it, without a project** (also `/`, and the root of every drive on Windows), Tracker doesn't start a program that lies directly in the start folder, or one in `node_modules/.bin` of it or of a folder above. A link that leads to such a program doesn't start it either. Every step of a link counts, here and in a project: also one that lies in such a folder and leads out of it. Directly in the start folder, this applies to links to programs, not to folders. Programs in folders below are started.

**Only in `node_modules` of the project:** not started, because what is in a project would then decide what runs on your computer. The page says how to install it for the computer.

**Windows proof:** a CI job installs the published Opum Tasks and Opum Context 1.0.1 with npm and has Tracker's own code find and start them, with a space in the path and with a search text that contains `&`, `%` and `"`.

## 3. Data flow

1. Note time, size and file number of every record file. Opening them isn't needed: 2 ms with 2,040 tasks [M].
2. If something differs from the last view, run six commands at the same time. Together 0.26 s with 2,040 tasks [M].
3. Compare the times again. If something changed meanwhile, the next round starts a second after this one began. Never two rounds at once. After 5 seconds without a quiet round, the newest answers without an error are shown as "Still changing"; after 10 seconds without such answers, the view counts as old (spec, section 4).
4. Every answer is checked against the fields Tracker needs. If one is missing or one command fails, and again a second later, the whole view counts as old. No mix of new and old lists.
5. Give the view a number and tell the browser "changed". It fetches the view.

| Command | Used for |
|---|---|
| `task list --include-archived --fields …` | every list and the graph. Without `--include-archived`, archived tasks are missing [M]. |
| `task list --ready --fields id` | which tasks are ready |
| `question list`, `decision list`, `milestone list --include-archived`, `draft list` | their views |
| `task view <id>` | the side panel, when it opens |
| `opum-context export`, `check`, `query -- <words>`, `graph` | docs. The words come after `--`, so a search can't become an option [M]. |
| `git rev-parse --show-toplevel` | which folder's records are shown (section 2a) |
| `git for-each-ref`, `worktree list`, `log`, `status`, `tag` | Git view |

**Size:** a real project with about 1,900 tasks gives 10.7 MB in full, 1.4 MB with the fields the lists show, and 0.8 MB when criteria are only counted [M]. The browser gets the last one. Whether that keeps the 100 ms of test 5 is measured in step 2; if not, only changed tasks are sent.

## 4. Addresses

| Address | Answer |
|---|---|
| `/`, `/assets/…` | the built page, scripts, styles, fonts. Only files from a list made at build time. |
| `/api/view` | all lists, with the number of the view, its time, and "old" with the reason |
| `/api/changes` | stays open and says when there's a new view |
| `/api/task/<id>` | one task in full. Only an id that is in the current view. |
| `/api/docs`, `/api/docs/<id>`, `/api/docs/search?q=` | docs |
| `/api/git` | branches, worktrees, commits, uncommitted files. Never a remote's address. |

For all of them: GET only, 127.0.0.1 only, exact host and port. `/api/` also requires that the browser marks the request as coming from this page (`Sec-Fetch-Site: same-origin`). Errors have a fixed form and never contain Git's own text.

**Policy:** `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. Images from other sites in docs load only when you ask: they need an exception that the design doesn't have yet, so stage 1 shows them as a link [P].

## 5. The page

**shadcn/ui on Base UI, not on Radix.** Tested in Chrome under the policy above with nine components each: dialog, select, menu, popover, tooltip, tabs, collapsible, search list, scroll area [M]:

| | Radix 1.8.4 | Base UI 1.9.0 |
|---|---|---|
| All nine open | yes | yes |
| Blocked by the policy | style tags for dialog, select and menu, and one on load | one on load, none with its switch `disableStyleElements` |
| Page behind a dialog stays still | no | yes |

- shadcn/ui is copied into the repository, not installed. Its Base UI variant has to be checked component by component when it's copied; tested so far are the parts underneath.
- Colours, fonts and spacing are Tailwind variables with the Opum values. Three fonts, 106 KB, with their licence texts.
- Versions tested together, all from before 11 December: React 19.3.1, Vite 8.4.2, Tailwind 4.3.5, Base UI 1.9.0, TypeScript 7.0.2, all MIT or Apache-2.0.
- No library for the address bar or for data: seven views, one source.

## 6. Folders

```
src/cli/      start, options, --json
src/server/   addresses, headers, built files
src/data/     run commands, check answers, compare file times
src/model/    from the answers to what a view shows. Pure functions, no Node, no React.
src/web/ui/   components and colours. Know nothing about Tracker.
src/web/views/  Overview, Backlog, Board, Decisions, Graph, Docs, Git
dist/         built, the only code in the package
```

A test refuses imports in the wrong direction: `ui` imports only itself, React and Base UI; `model` imports nothing outside; views get data as properties and never fetch it.

**Later use by other Opum products:** `src/web/ui` and `src/model` can then move into a package of their own without changes. Not now: a second package needs its own name and release.

## 7. Moving from Bun to Node

| Today | Then |
|---|---|
| Node start file `bin/opum-tracker.cjs` looks for Bun 1.3.14 and starts `opum-tracker.ts` in it (since 1.0.0) | compiled JavaScript, Node 22 or newer. The start file and its search for Bun go. |
| `Bun.serve`, `Bun.spawnSync` | `node:http`, `node:child_process` |
| 18 test files with `bun:test` | Vitest, for server and page alike. Bun leaves completely, so there's one tool less to pin [P]. |
| `bun.lock`, `.bun-version` | `package-lock.json`, `.node-version` |
| CI, `release.yml`, `check-package.mjs` | the same steps with npm. The checks keep their names "check" and "lore check", because both are required. |
| new: `src/data/start-program.ts` | finds and starts programs (section 2a), used for Git at first. Opum Tasks and Opum Context follow in step 2, but their Windows proof comes now. |
| `zod` reads record files | `zod` checks the answers of the commands |

**What stays from 1.0.0:** Git is started by its full path with the cleaned environment that `current-release.ts` already uses. The CI job `start-file` keeps testing the packed program on Linux, macOS and Windows, then with Node alone.

**OTRK-16** (improve the search for Bun) loses its reason with step 1, and OTRK-17 loses a part.

**Runners:** this repository is public, so CI uses only GitHub's own runners.

## 8. Steps

Each step is its own pull request with its tests, reviewed by Opus before it lands.

| Step | Content | Spec tests |
|---|---|---|
| 1 | From Bun to Node and npm, and the rule for starting programs. The page and `--json` stay exactly as they are. | 17, 19, 20, 22, part of 18 |
| 2 | Server, data through the commands, live updates, Overview. **First version to look at.** | 1, 2, 3, 4, 5, 8, 10, 13, 21 |
| 3 | Backlog, Board, Decisions, side panel, Graph | 14, 15 |
| 4 | Docs | 6 |
| 5 | Git | 6, 11 |
| 6 | Old view, newer format, accessibility, package, Linux | 7, 9, 12, 16, 18 |

Test 2 in the spec also covers step 2 on Linux. Step 1 touches the package file, the lockfile and CI; this repository's own move to `.opum/tasks/` stays out of all six.

## 9. Decided in the review

1. Opum Tasks 1.0.2 names a broken record and refuses a newer format. Building starts now; Tracker is released only after 1.0.2.
2. The texts that say "works alone" and "runs on Bun" change. ADR 0002 here is accepted.
3. Tracker's own rule for starting programs, no dependency on Opum Core.
4. OTRK-16 and OTRK-17 are folded into step 1. No Tracker 1.0.1.
5. Step 1 comes before the visible page.

## 10. Not established

- Everything on Node 22 itself: measured with Node 24 and Bun.
- How long the browser needs for 0.8 MB, and the graph with 2,000 tasks.
- Windows with Opum Tasks and Opum Context as commands. The start file itself is tested there.
