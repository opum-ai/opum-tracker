---
# yaml-language-server: $schema=../../.lore/schemas/spec.schema.json
type: Spec
title: "Opum Tracker stage 1: see everything, live"
summary: What the live page of stage 1 shows, how it follows changes, what it does when something is wrong, and the 22 tests it has to pass.
status: stable
generated:
  by: lore/0.15.1
  at: 2026-12-26T05:55:05.269Z
---


# Opum Tracker stage 1: see everything, live

Approved on 26 December 2026. Tracked as OTRK-18. How it's built: [technical design](tracker-stage-1-design.md). Decisions: DEC-308, DEC-347.

Marks: **[M]** measured, **[S]** read in Tracker's source at 1.0.0, **[P]** proposed.

## 1. What you get

You open one page and see what needs you, what is moving, what comes next, and the docs behind it. The page follows the work while agents change records. It changes nothing.

**For whom:** one person with many agents, in one project. Records can also arrive through Git with other people's names on them, and the page shows those names correctly. Tracker itself doesn't connect people or projects.

It works with the released Opum Tasks 1.0 and Opum Context 1.0 and shows only what they store. Epics, stages, levels and results come in stage 2.

**Not in stage 1:** changing anything, drag and drop, the approved work model, records from other copies of the code, pull requests.

## 2. What the released page lacks

| Today | Mark |
|---|---|
| The page is built once, when Tracker starts. A change shows only after a restart. | S |
| One broken task record, and Tracker doesn't start. | S |
| It shows tasks, milestones, decisions, questions and the current release, but no ideas, graph, branches or docs. | S |
| It doesn't use the Opum brand. | S |

## 3. What the page shows

| View | Content, all from 1.0 records |
|---|---|
| Overview | Open questions, proposed decisions, tasks assigned to you; in progress; next in the backlog; open milestones; what happened lately |
| Backlog | Every task with the status To Do, in backlog order, or by milestone; ready or what it waits for; who it's for; ideas below |
| Board | Five columns, one for each status; rows by milestone |
| Decisions | Open questions first, then settled ones, with search |
| Graph | What waits for what, from one task outwards; a loop is shown as an error |
| Docs | List by type, search, the doc itself, broken links, and the tasks that link to it |
| Git | Branches that name a task, how far they are from main, uncommitted files, commits since the last release |
| Side panel | Every field of a task, question, decision or milestone that has a value |

**Rules**
1. **Ready comes from Opum Tasks itself** (`task list --ready`). Tracker has no rule of its own for it. If tasks wait for each other in a loop, Opum Tasks gives no ready list; the page then names the loop and shows no ready list.
2. **The page never says "Nothing needs you",** only "Nothing in this copy needs you". It can't see another computer or clone. If this clone has other branches or worktrees, including worktrees without a branch, it adds that questions there appear only after they're merged.
3. **Who you are:** `--me <name>`, or a choice from the assignees on the page, because agents are assignees too. Without a name, the page shows questions and decisions, and says that it can't tell which tasks are yours. The choice lasts until Tracker stops.
4. **A question shows its answer as a command to copy,** built only from the id, the option and your name. The page never runs it.
5. **A command inside a task** is shown whole, with hidden characters spelled out, and is never run.
6. **Status colours** always come with a word or an icon.
7. **While the view is old or still changing** (sections 4 and 6), the page claims nothing that needs complete data: no "Nothing in this copy needs you", no ready list without the mark, and no answer command, because the question may already be answered.

## 4. Following changes

| What | How often [P] | Shown within |
|---|---|---|
| Tasks, questions, decisions, milestones, ideas | file times compared once a second; if something differs, Opum Tasks is asked again: 0.3 s for all six lists with 2,040 tasks [M] | 2 seconds |
| Branches, worktrees, commits | once a second; about 15 ms for all three [M] | 2 seconds |
| Docs | file times once a second; if something differs, the list is read again | 4 seconds |
| Uncommitted files | every 5 seconds, only while the Git view is open; 21 ms with 2,800 files [M] | 6 seconds; the page shows the time of the last look |

When no page is open, Tracker looks for nothing. When Tracker stops, the page says so and since when.

If the data folder, `tasks/`, `completed/` or a single record is a link that leads out of the project, Tracker looks at names, times and sizes behind it, never at contents, and only at what Opum Tasks reads itself.

**Why not file watching?** Measured on this Mac with Bun 1.3.14 [M]. It has to be repeated on Node 22; comparing file times doesn't depend on it:

| Test | Result |
|---|---|
| Bun's file watching, 80 replaced files in three runs | missed all 80 |
| Comparing time, size and file number, 60 of these changes | noticed all 60 |
| Asking for times: 2,040 and 10,040 tasks | 2 ms and 10 ms |
| `opum-tasks task list`: 2,040 and 10,040 tasks | 0.15 s and 0.28 s |

### Half-finished changes
Switching a branch, a merge or `task complete` changes several files in a row. A read in between can see a task twice, not at all, or half a file.

**The rule:** note the file times, run the commands, compare the file times again, and show the result only if nothing changed meanwhile. An error counts only if it's still there at a second look about a second later.

Measured by switching a copy of a real project 20 times between two commits with about 1,900 and 1,500 tasks, about 1,000 files different [M]:

| Reader, with Opum Tasks 1.0.1 doing the reading | Wrong views | False errors | Right views |
|---|---|---|---|
| shows what it gets, looking every 0.1 s and every 1 s | 1 and 1 | 0 | 28 and 23 |
| with the rule, every 0.1 s and every 1 s | **0 and 0** | **0** | 20 and 20, one for each switch |

### When agents never stop writing
One round of commands at a time, and at most one per second. If a change comes during a round, the next round starts a second later.

| Without a quiet round for | The page shows |
|---|---|
| up to 5 seconds | the last view, unchanged |
| more than 5 seconds | the newest answers that came without an error, marked **"Still changing"** with the time. Single records are right, but a task that is being moved can be missing for a moment, so rule 7 applies. |
| 10 seconds without any answer free of errors | the last view, marked as old |

Once `--json` or the first view reads the project, it gives an answer even if a disk stops answering; the process itself may only end when the disk does. After those 10 seconds a disk that is slow to answer gets one second more once the commands have ended. After 25 seconds in all, Tracker gives up on the disk, while a command that is still running has its own limit.

With the first quiet round, both marks go.

What you're reading, typing in search or have selected stays where it is when the page updates.

## 5. Docs

The page uses Opum Context's own commands, so it doesn't repeat its rules.

| Command | Used for | 8 docs, 508 docs [M] |
|---|---|---|
| `export` | list, text, and which files to follow | 0.2 s, 0.4 s |
| `check` | broken links | 0.2 s, 0.6 s |
| `query` | search | 0.9 s, 1.1 s |
| `graph` | what links to what | 0.9 s, 1.1 s |

Search starts when you pause typing, says that it's searching, and never holds up the rest of the page. Results are kept until a doc changes. The search times are without OpenSSL 3, where Opum Context uses its slower search.

- **Without Opum Context,** the Docs view is absent and one line says how to get it. Everything else works.
- If Opum Context reports a problem, such as a version of Opum Tasks it can't use, the Docs view shows that in one line.
- Text from a doc can't add scripts or markup. Images from other sites are shown as a link.

## 6. When something is wrong

| Case | What the page does |
|---|---|
| A broken record at start | Tracker starts, shows no tasks, and says that Opum Tasks reports an invalid record. **With Opum Tasks 1.0.2:** also the file and the reason. |
| A record breaks while the page is open | It keeps the last good view, marks it as old with the time, and says that Opum Tasks reports an invalid record without naming it. It doesn't guess which. **With Opum Tasks 1.0.2:** the file and the reason. Rule 7 applies. It recovers by itself when the record is fixed. |
| A record in a newer format | The same two cases, with "Update Opum Tasks." Needs Opum Tasks 1.0.2, see section 10. |
| Opum Tasks isn't installed, or is too old for this project's folder | One sentence: what is missing and how to get it. `--json` ends with an error and the same sentence. |
| Opum Tasks is only in this project's `node_modules` | It isn't started. The page says: "Opum Tasks is only installed inside this project. Install it for your computer: npm install -g @opum-ai/tasks". The same for Opum Context. |
| Files or folders a newer Opum Tasks adds beside the records | The page works, and says that this project uses features it doesn't show yet |
| `.opum/tasks/` and `.quest/` both exist | Opum Tasks reads `.opum/tasks/` and says so. The page and stderr repeat it. |
| No records at all | Says how to start |
| Git is missing, or this isn't a Git project | Opum Tasks 1.0 refuses to work there [M]. The page says so and what to do. |
| A loop between tasks | Named on the page and shown in the graph |

## 7. Safety

- **It never writes** a record, a doc, a setting or Git's index. It uses only a fixed list of read commands of Opum Tasks, Opum Context and Git, with arguments passed separately and never through a shell. Reading with Opum Tasks 1.0.1 changed no file and no file time in projects with 40, 2,040 and 10,040 tasks [M]. Git runs with `--no-optional-locks`.
- **It never starts a program from the project folder.** Git, Opum Tasks and Opum Context are started by their full path, found in the absolute folders of PATH that aren't inside the project. An empty entry, "." and relative entries don't count. What it starts gets the same cleaned PATH.
- **No shell, also on Windows.** A `.cmd` file is only read to find the Node program behind it. If it names none, Tracker says so and starts nothing.
- It answers only GET, only on 127.0.0.1, only for the exact host and port, as today. New addresses follow the same rule and refuse requests that a browser marks as coming from another site.
- **Other programs on this computer can read the page,** also those of other users who are signed in to it. That is so today, and it stays in stage 1. Don't run Tracker on a shared computer if the records are confidential.
- **The page never shows the address of a remote,** also not in an error, because it can contain a password. Errors from Git are replaced by the page's own words.
- The page loads nothing from the network. Fonts are part of the package (106 KB for three) with their licence texts.
- The content security policy stays closed. It opens only for this server's own scripts, styles, data and fonts, never for styles or scripts inside the page (`'unsafe-inline'`).

## 8. Version, and what stays the same

- **Version 1.1.0** [P]. It needs Node 22 or newer instead of Bun, and Opum Tasks. Publishing it is a separate decision.
- **Must work with** Opum Tasks and Opum Context 1.0.0 and 1.0.1, and with the older `quest` 0.15.1 as long as the project still uses `.quest/`: it returned all six lists there [M]. A first check found no difference that matters here [M]: the same ready tasks, the same list of commands and fields in Opum Tasks except one new field in the reply of `migrate`, the same 33 commands and options in Opum Context, the same replies from the four commands of section 5 except for the version number and a checksum in `export`, the same speed for `export` and `check`, and Tracker 1.0.0 reads the records that 1.0.1 writes. All tests of section 9 run against both versions.
- `opum-tracker`, `--json`, `--root`, `--port`, and every key `--json` prints today. New keys may be added. Exit codes stay, except where Opum Tasks or Git is missing, or the folder isn't in a Git project: today that works, then it's an error.
- The data is the same: for two real projects and three variants of an example project, more than 800 tasks and 200 decisions together, each record from the commands was equal to the file [M].
- Decisions and milestones come sorted by id. Fields that Opum Tasks doesn't return are missing: `at` of a decision, and keys its format doesn't know.
- If the records keep changing for 10 seconds, `--json` prints the newest answers with the extra key `"stillChanging": true` and a warning on stderr. The exit code stays 0.
- Tracker shows what Opum Tasks answers in the folder it is started in, always. In a subfolder that is the whole Git project.
- The current release moves from its own tab into Git.
- The tab "Issues" becomes Backlog, Board and All tasks. "To-dos" goes, because To Do is a status.

## 9. Done means

Each line has a test that fails when the rule is broken.

1. For the example project and a 2,000-task project, the page and `opum tasks task list --ready` name the same tasks. With a loop, the page names it and shows no ready list.
2. Each of 60 changes (new, changed, moved to `completed/`, deleted, in a new folder) shows within 2 seconds. None is missed.
3. **Twenty branch switches with 2,000 tasks: no wrong number and no false error in between.** With a delay built into the command, the same test without the rule of section 4 must fail.
4. A file that is half written for less than a second causes no error. One that stays broken is reported within 4 seconds.
5. With 2,000 tasks, the first page is ready within 1 second of the request, and an update takes at most 100 ms in the browser.
6. Changes to docs, branches, worktrees and uncommitted files show within the times of section 4.
7. After every view was opened and every search was run, each file in the project and Git's index are byte for byte the same.
8. A test server on another port, posing as a website, can't read any address. Every method except GET is refused.
9. With a record broken while the page is open, the page shows the last good view, the time, the file and the reason, and none of the claims in rule 7. After the repair it's current again, without a restart.
10. "Nothing needs you" never appears. With another branch, a worktree, or a worktree without a branch, the extra line does.
11. A remote address with a password in it never appears in the page, its data, or an error, also when Git fails.
12. A newer record format is refused with the file and the value. An unknown folder beside the records doesn't stop the page.
13. Without Opum Context and with zero tasks, every remaining view works. Without Opum Tasks, without Git, or with an Opum Tasks that is too old, the page says exactly what is missing.
14. Every field in Opum Tasks 1.0's record types is either shown or on a written list with the reason. A new field fails the test.
15. Text in a task, question, doc, branch or commit can't add markup or run anything.
16. All views pass the automatic accessibility checks in light and dark, at 390, 1,100 and 1,440 pixels, work with the keyboard alone, and have no sideways scrolling of the page.
17. Every key of today's `--json` output is still there with the same meaning.
18. The packed package starts on Node 22 and shows the page without a network and without Bun.

Added with the review of draft 3:

19. On Windows, Linux and macOS, Tracker finds and starts Opum Tasks and Opum Context as npm installs them, without a shell.
20. Fake `git`, `opum-tasks`, `quest`, `opum-context`, `lore` and `node` in the project folder are never started, also when PATH contains an empty entry, ".", a relative folder, a folder in the project or its `node_modules/.bin`.
21. While records change ten times a second for 30 seconds, there's never more than one round at a time or per second, the page shows data no older than 7 seconds, marked as still changing, and it is quiet again within 3 seconds after the last change.
22. Every version is pinned exactly, nothing runs on install, and the licence of everything in the built files is in the package. A new library without its licence fails the test.

Tests 2 to 4 also run on Linux in CI, because the measurements are from one Mac.

## 10. Decided in the review

1. A record that breaks while the page is open: keep the last good view, marked as old, with rule 7.
2. Docs through Opum Context's commands. About a second for a search is fine.
3. The answer as a command to copy: yes, but not while the view is old.

4. Data through the commands of Opum Tasks and Opum Context, not through Tracker's own reading. Node and React instead of Bun and hand-written pages. No database.

**What draft 2 promised and the commands of 1.0.1 can't do** [M]:

| Promise | What happens | Proposal |
|---|---|---|
| A broken record: name the file and the reason (test 9) | "Invalid task state.", without a file or a field, and no other task is returned | Opum Tasks 1.0.2 names file, field and value. Until then the page says that it isn't named. |
| A newer record format is refused (test 12) | **Accepted without a word.** `schemaVersion: 2` and an unknown `$schema` are read as if they were known, and `doctor` says healthy. The same for questions, decisions and milestones. | Opum Tasks 1.0.2 refuses it with file and value |
| Works without Git (test 13) | Opum Tasks refuses every command | Accepted. One sentence on the page. |
| Works without Opum Tasks | Follows from reading through its commands | Accepted. One sentence on the page. |

**Building can start without 1.0.2. Releasing can't:** tests 9 and 12 stay red until then.

## 11. Not established

- Safari, Firefox, a screen reader, Linux and Windows. On Windows, starting a command that npm installed needs extra care.
- Comparing file times on network drives.
- How long the graph takes to draw with more than 2,000 tasks.
- Search times with OpenSSL 3, and whether Opum Context then writes a cache outside the project.
