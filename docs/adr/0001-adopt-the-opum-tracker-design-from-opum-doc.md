---
# yaml-language-server: $schema=../.lore/schemas/adr.schema.json
type: ADR
title: Adopt the Opum Tracker design from opum-doc
description: Opum Tracker implements, and does not redesign, the design of record in opum-doc's rebrand ADR section 14 and DEC-308.
summary: Section 14 of opum-doc's rebrand ADR and DEC-308 are the design of record; this ADR records the adoption and the read-only and data-directory contracts.
status: stable
generated:
  by: process:opum-tracker-bootstrap
  at: 2026-12-11T00:00:00Z
decisions:
  - DEC-308
  - DEC-317
---

# Adopt the Opum Tracker design from opum-doc

## Status

Stable. Adopted 2026-12-11 at bootstrap; supersedes nothing.

Since 2026-12-26, [ADR 0002](0002-build-on-node-and-react-and-read-through-commands.md)
replaces decisions 3 and 5 and changes decision 1.

## Context

Opum Tracker is created by the Opum rebrand (DEC-305, DEC-308). Its design of
record is section 14 of opum-doc's
`docs/adr/adopt-one-opum-brand-with-an-opum-core-launcher-and-plain-named-modules.md`,
tracked as ODOC-674, with the import layout fixed by DEC-317 Q9. This repository
holds no design authority of its own; it implements that design and is the sole
mutation owner of the implementation.

## Decision

1. **The page is read-only over task records.** Opum Tracker reads the
   repository's Opum Tasks records and never writes them. A task change runs
   `opum tasks`, so Opum Tasks stays the only writer; without it the page is
   read-only (ADR section 14, section 5).
2. **The data directory is classified exactly as Opum Tasks classifies it.**
   `.opum/tasks/` is `new`, `.quest/` is `legacy`, both present is `both`,
   neither is `none` (mirrors opum-tasks `src/domain/data-directory.ts`,
   OTSK-600). On `both`, reads take `.opum/tasks/` and the conflict is surfaced
   on stderr; it is never silently resolved.
3. **Records are validated, and an unknown schema version fails closed**, with
   an error naming the file and the value.
4. **The import layout is the legacy `.quest/`.** At import no migrate command
   exists, so this repository imports in `.quest/` and moves to `.opum/tasks/`
   in the same per-repository migration wave as the rest of the fleet
   (DEC-317 Q9).
5. **The module has its own version line and runs on Bun.** It takes a caret
   range of Opum Core once Core publishes at 1.0.0 (ADR section 6, section 14).

## Consequences

- The first read-only slice is the Overview and Issues tabs, scoped to this one
  repository. Current release, decisions and planner follow; performance
  metrics last.
- The repository carries no Core dependency until Core first publishes, because
  an unresolvable dependency would break install. The caret range lands in the
  change that first consumes it.
- Publication, tagging and dist-tags are tier 3 and belong to the operator, not
  to this repository's CI.

## References

- opum-doc `docs/adr/adopt-one-opum-brand-with-an-opum-core-launcher-and-plain-named-modules.md`
  section 14, DEC-308.
- DEC-317 Q9 and (a14): the legacy `.quest/` import and the 0.15-line tracker CLI.
- ODOC-674: the dispatch task for this repository.
