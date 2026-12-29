#!/usr/bin/env bash
# Pre-commit: auto-apply ESLint fixes to staged TypeScript/ESM files and
# re-stage them. Unfixable errors block the commit. Wired up as a trunk
# action (see .trunk/trunk.yaml) because trunk owns this repo's git hooks.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

files=()
while IFS= read -r file; do
  if git diff --quiet -- "$file"; then
    files+=("$file")
  else
    # Lint the staged blob without fixing or re-staging the working copy.
    git show ":$file" | bunx eslint --stdin --stdin-filename "$file" --no-warn-ignored
  fi
done < <(git diff --cached --name-only --diff-filter=ACMR -- '*.ts' '*.mts' '*.mjs')

[ ${#files[@]} -eq 0 ] && exit 0

bunx eslint --fix --no-warn-ignored "${files[@]}"
git add "${files[@]}"
