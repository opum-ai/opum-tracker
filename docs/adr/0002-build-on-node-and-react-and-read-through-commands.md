---
# yaml-language-server: $schema=../../.lore/schemas/adr.schema.json
type: ADR
title: Build Opum Tracker on Node and React, and read through the commands of Opum Tasks and Opum Context
description: Opum Tracker runs on Node 22, its page is built with React, and all its data comes from the commands of Opum Tasks, Opum Context and Git.
summary: Node 22 instead of Bun, a React page built in advance, data only through commands, no database. Replaces decisions 3 and 5 of ADR 0001 and changes decision 1.
status: stable
decisions:
  - DEC-308
  - DEC-347
generated:
  by: lore/0.15.1
  at: 2026-12-26T05:55:05.470Z
---


# Build Opum Tracker on Node and React, and read through the commands of Opum Tasks and Opum Context

## Status

Accepted on 26 December 2026. Names DEC-308 and DEC-347 (a2). It replaces
decisions 3 and 5 of [ADR 0001](0001-adopt-the-opum-tracker-design-from-opum-doc.md)
and changes decision 1: Opum Tracker still writes no record itself, but no
longer works without Opum Tasks.

## Context

Opum Tracker 1.0.0 reads the record files itself, runs on Bun and builds its
page once, when it starts. DEC-347 makes it live, and later interactive.

- Reading the files itself means repeating the rules of Opum Tasks, for example
  for "ready".
- People who install the npm package shouldn't need Bun.

## Decision

1. Node 22 or newer, published as compiled JavaScript.
2. React 19, Vite, TypeScript, Tailwind 4 and shadcn/ui on Base UI, all built in
   advance.
3. A small `node:http` server that only reads, for this computer only, with a
   closed content security policy.
4. All data comes from the commands of Opum Tasks, Opum Context and Git. File
   times only tell when to ask again.
5. Programs are started by their full path, never from the project folder and
   never through a shell.
6. No database.

## Consequences

- There is one set of rules, in Opum Tasks. A gap in a command is closed there,
  not worked around here.
- Opum Tracker needs Opum Tasks and a Git project. Without them it says in one
  sentence what is missing.
- A broken record can't be named, and a newer record format isn't refused, until
  Opum Tasks does both. Opum Tracker isn't released with this design before then.
- Each change costs about 0.3 seconds with 2,000 tasks.

## Rejected

- **Next.js:** brings its own server and features that a local page doesn't use.
- **SQLite:** a second copy that can be out of date, without a gain in speed.
- **Radix components:** they need style tags that the policy blocks.
- **An Opum Tasks inside the package:** it could be older than the one that
  writes the records.

The details are in the [technical design](../specs/tracker-stage-1-design.md).
