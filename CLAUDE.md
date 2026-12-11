# Opum Tracker

The free, local, single-repository tracker page for one repository (DEC-308).
Package `@opum-ai/tracker`, command `opum tracker`, binary `opum-tracker`.

@~/.claude/opum-fleet-operating.md

<!-- opum:repo-profile:begin -->
## opum-tracker — repository profile

Facts true of this repository only. The operating model above is byte-identical
fleet-wide; this block is where repositories legitimately differ. Keep these
headings, in this order, and write "None known." rather than deleting one that
has no entries yet.

### Role

Opum Tracker: package `@opum-ai/tracker`, command `opum tracker`, binary
`opum-tracker`. It is the free, local tracker for one repository, showing the
repository it runs in as one page with the core tabs of the ODOC-642 prototype
scoped to that repository (DEC-308; rebrand ADR section 14). It reads, and never
writes, task records. Tracker prefix `OTRK`, imported in the legacy `.quest/`
layout (DEC-317 Q1 and Q9). It has its own version line (0.1.0 at bootstrap),
depends on a caret range of Opum Core per ADR section 6 once Core publishes, and
runs on Bun like the other command-line modules.

### Retirement machinery carried here

None known. This repository is a fresh seed (README.md only at 269ed9e); no
predecessor code, package or command is retired here. Re-check when the first
slice lands.

### What other repositories read from here

- The `opum-tracker` binary, dispatched as `opum tracker` by the Opum Core
  launcher (ADR section 14).
- The read-only page it serves locally, for the operator's own use.
- Its `.quest/` task records, read by the fleet's tracker integrity check and
  opum-app like any repository's.
- Nothing else yet: the bootstrap publishes no shared library export.

### Constraints and couplings to respect

- **Read-only over task records.** It never writes `.opum/tasks/` or `.quest/`.
  A task change runs `opum tasks`, so Opum Tasks stays the only writer; without
  it the page is read-only (ADR section 14, section 5).
- **Data-directory classification mirrors Opum Tasks exactly**: `.opum/tasks/`
  is `new`, `.quest/` is `legacy`, both present is `both`, neither is `none`
  (opum-tasks `src/domain/data-directory.ts`, OTSK-600). On `both`, reads take
  `.opum/tasks/`, but the tracker surfaces the conflict on stderr and never
  silently picks one.
- **Fails closed** on a record it cannot validate or a schema version it does
  not know, naming the file and the value.
- **Core dependency timing.** ADR section 6 and section 14 give the module a
  caret range of `@opum-ai/core`, but Core first publishes at 1.0.0 on
  28 December 2026. Until then this repository carries no Core dependency; adding
  an unresolvable one would break install. Land the caret range in the change
  that first consumes it.
- **Bun runtime.** `bun install --frozen-lockfile --ignore-scripts` on CI; no
  lifecycle scripts on a runner (DEC-240 item 1).
- **No rulesets on `dev` or `main`** as read on 2026-12-11; required checks land
  at the operator's 18 December sitting (ADR section 12; DEC-317 Q13). Say "no
  checks configured" for a `dev` PR until then.
- **Floor paths.** Every PR here touches the package manifest, the lockfile, the
  CI workflow or the settings, so under DEC-335 it merges only after an Opus
  PR-head review.
- **Tier 3 stays the operator's.** Registry publication, dist-tags and npm name
  reservation are tier 3; nothing here publishes, tags or stages.
<!-- opum:repo-profile:end -->

<!-- quest:agent-instructions:begin -->
# Quest agent instructions

This project uses Quest CLI 0.15.1 for tracker operations. Run `quest manifest --json` to discover the supported command contract.

Read the matching guide before tracker work: `quest instructions overview` for the command set and machine contract, `quest instructions task-creation` before creating or splitting tasks, `quest instructions task-execution` before claiming, planning, or recording progress, `quest instructions task-finalization` before checking acceptance criteria or closing a task, and `quest instructions workspace` for initialization, managed instructions, and Backlog.md migration. `quest instructions --list` lists every guide. Search for an existing record with `quest search "<query>" --json` before creating one, and run `quest help <command>` for a command's options and examples.

Quest writes require an explicit actor declaration: `--actor <id> --actor-kind human` for a person, or `--actor <id> --actor-kind delegated-agent --accountable-human <id>` for an agent acting on a person's behalf. Do not edit Quest-authored records directly. CI should run `quest agents --check --require-installed --target claude`: current instructions, and a version-only difference (only the pinned Quest CLI version number is stale) both exit 0; missing, drifted, or malformed managed instructions exit 6. Quest does not retry write conflicts automatically; callers should read the latest task state and perform their own bounded retry when a command returns conflict/exit 5.
<!-- quest:agent-instructions:end -->

<!-- lore:agents:begin -->
This repo uses **lore** — an OKF-native documentation CLI — for the docs bundle under `docs/`.
Drive docs work through `lore` (not a plain editor or `grep`) so Story <-> Task coupling, managed
blocks, and cross-links stay coherent.

- **Find and read docs:** `lore query "<words>" --limit 5`, then `lore read <id>` for the best hit.
- **Skill:** installed from the `opum-lore` Claude Code plugin, not this repository — how to drive lore.
- **Just-in-time detail:** run `lore instructions` for the canonical agent loop, then
  `lore instructions <topic>` (`retrieval`, `linking`, `sync`, `check`, `validation`, `types`, `workspace`, `agents`).
<!-- lore:agents:end -->
