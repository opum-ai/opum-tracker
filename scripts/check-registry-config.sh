#!/usr/bin/env bash
# Refuse a committed registry-redirecting config before install.
#
# A committed .npmrc can redirect the registry or carry a token; a committed
# bunfig.toml can do the same through [install] registry and scopes. Neither
# belongs in this tree. This repository pins Bun through .bun-version and needs
# no bunfig.toml; a legitimate one would be a reviewed change that relaxes this
# guard deliberately, not a silent addition.
#
# Usage: check-registry-config.sh [root]   (default: .)
set -euo pipefail

root="${1:-.}"

found="$(find "$root" \( -path "$root/.git" -o -name node_modules \) -prune -o \
  \( -iname '.npmrc' -o -iname 'bunfig.toml' \) -print)"

if [ -n "$found" ]; then
  echo "::error::a committed registry-redirecting config is refused (it can redirect resolution or carry a token): $(printf '%s' "$found" | tr '\n' ' ')" >&2
  exit 1
fi

echo "no .npmrc or bunfig.toml in the tree"
