#!/usr/bin/env bash
# Fail if client-identifying content reaches this public repository.
#
# The repo is published. Client names, their repository names, ticket keys and
# meeting titles must never appear in it — examples use placeholders (Acme,
# Globex, PROJ-nnn). See plugins/obsidian/README.md for the three tiers.
#
# Terms live in scripts/client-terms.txt, one extended-regex per line, so the
# list can be updated without touching this script. That file is gitignored:
# it would otherwise be the leak it exists to prevent. Start from
# scripts/client-terms.example.txt. No list means no check — a contributor who
# works with no clients is never blocked.
#
# Modes:
#   (none)      tracked + untracked-but-not-ignored files in the working tree
#   --staged    the staged blobs only, as the pre-commit hook runs it
#   --history   every blob in every reachable commit
#   --message <file>  one commit message, as the commit-msg hook runs it
#   --messages [range]  every commit message in a range (default: all)
#   --quiet     report locations only — never the matched text
#
# Commit messages need the same rule as file content, and are worse to get
# wrong. They travel further — pull request titles, notifications, release
# notes, a `git log` pasted into an issue — and a changelog generator turns
# them into a shipped artefact. They are also the one thing a later cleanup
# cannot fix quietly: redacting a file is a commit, redacting a message is a
# history rewrite.
#
# --quiet exists for CI. A failure report that quotes the match puts the very
# string this check protects into a build log, which is public for a public
# repo. Locally the full context is printed, because the machine running it
# already holds the term list.
#
# --staged reads staged *content*, not the file on disk. A partially staged
# file can differ from its working copy, and the commit records the staged one.
#
# --history is the check that catches a leak already committed. The working
# tree going clean does not clean the history behind it: a fix commit corrects
# the tip and leaves the earlier blob exactly where it was, published. Stale
# local branches count as reachable, so prune before reading its output as a
# statement about what is published.
set -uo pipefail

cd "$(git rev-parse --show-toplevel)" || exit 2

TERMS_FILE="scripts/client-terms.txt"
if [ ! -f "$TERMS_FILE" ]; then
  echo "check-no-client-content: no $TERMS_FILE — skipping."
  echo "  cp scripts/client-terms.example.txt $TERMS_FILE and fill it in."
  exit 0
fi

PATTERN=$(grep -vE '^\s*(#|$)' "$TERMS_FILE" | paste -sd'|' -)
if [ -z "$PATTERN" ]; then
  echo "check-no-client-content: $TERMS_FILE has no terms — skipping."
  exit 0
fi

# A valid expression with no input returns 1. A syntax error is not a clean scan.
grep -E -e "$PATTERN" </dev/null >/dev/null
[ "$?" -eq 1 ] || exit 2

# The lockfile's integrity hashes collide with short terms, and these two files
# necessarily name the thing they look for.
EXCLUDE='^(bun\.lock|scripts/check-no-client-content\.sh|scripts/client-terms(\.example)?\.txt)$'

# Pull --quiet out of the arguments so it can appear anywhere without being
# mistaken for a mode, a range or a message path.
QUIET=0
ARGS=()
for arg in "$@"; do
  if [ "$arg" = "--quiet" ]; then QUIET=1; else ARGS+=("$arg"); fi
done

MODE="${ARGS[0]:-worktree}"
HITS=""

case "$MODE" in
  --message)
    # Trunk does not expand ${TRUNK_GIT_STDIN_FILE} in an action's `run:`, so
    # the path arrives empty when this runs as a trunk action. Read it from the
    # environment instead, then fall back to git's own message file. Relying on
    # the argument alone made the hook fire and then fail on an empty path —
    # which at least failed loudly, unlike the hook that never fired at all.
    FILE="${ARGS[1]:-}"
    [ -n "$FILE" ] || FILE="${TRUNK_GIT_STDIN_FILE:-}"
    [ -n "$FILE" ] || FILE="$(git rev-parse --git-dir)/COMMIT_EDITMSG"
    [ -f "$FILE" ] || { echo "check-no-client-content: no message file at '$FILE'" >&2; exit 2; }
    # Skip the comment lines git adds to the template; they are never committed.
    match=$(grep -vE '^\s*#' "$FILE" | grep -IinE -e "$PATTERN")
    if [ -n "$match" ]; then
      if [ "$QUIET" -eq 1 ]; then
        HITS="the commit message names a protected term"
      else
        # shellcheck disable=SC2001 # sed indents every line of a multi-line value
        HITS=$(echo "$match" | sed 's/^/    /')
      fi
    fi
    ;;

  --messages)
    RANGE="${ARGS[1]:-}"
    revisions=$(mktemp) || exit 2
    trap 'rm -f "$revisions"' EXIT
    git rev-list "${RANGE:-HEAD}" > "$revisions" || exit 2
    while IFS= read -r sha; do
      message=$(git log -1 --format=%B "$sha") || exit 2
      if grep -IiqE -e "$PATTERN" <<< "$message"; then
        if [ "$QUIET" -eq 1 ]; then
          HITS="${HITS}${sha}
"
        else
          HITS="${HITS}${sha:0:8} $(git log -1 --format=%s "$sha" | cut -c1-60)
"
        fi
      fi
    done < "$revisions"
    ;;

  --history)
    # Walk every blob once. Paths repeat across commits; report each path once.
    HITS=$(git rev-list --objects --all \
      | awk 'NF>1 {print $1" "$2}' \
      | while read -r sha path; do
        echo "$path" | grep -qE "$EXCLUDE" && continue
        [ "$(git cat-file -t "$sha")" = blob ] || continue
        if git cat-file -p "$sha" | grep -IiE -e "$PATTERN" >/dev/null; then
          echo "$path"
        else
          # grep -I stops reading a binary blob early, so the producer can
          # end with SIGPIPE (141). Any other producer failure is a read error.
          status=( "${PIPESTATUS[@]}" )
          [ "${status[1]}" -eq 1 ] || exit 2
          [ "${status[0]}" -eq 0 ] || [ "${status[0]}" -eq 141 ] || exit 2
        fi
      done | sort -u) || exit 2
    ;;

  --staged)
    paths=$(mktemp) || exit 2
    trap 'rm -f "$paths"' EXIT
    git diff --cached --name-only -z --diff-filter=ACMR > "$paths" || exit 2
    while IFS= read -r -d '' f; do
      [[ "$f" =~ $EXCLUDE ]] && continue
      match=$(git show ":$f" | { grep -IinE -e "$PATTERN" || [ "$?" -eq 1 ]; } | sed -n '1,3p') || exit 2
      if [ -n "$match" ] && [ "$QUIET" -eq 1 ]; then
        HITS="${HITS}${f}
"
      elif [ -n "$match" ]; then
        # shellcheck disable=SC2001 # sed indents every line of a multi-line value
        HITS="${HITS}${f}:
$(echo "$match" | sed 's/^/    /')
"
      fi
    done < "$paths"
    ;;

  *)
    FILES=$(git ls-files --cached --others --exclude-standard | grep -vE "$EXCLUDE")
    [ -z "$FILES" ] && exit 0
    # --quiet lists the files only (-l). Without it grep prints each
    # matching line, and the line holds the term.
    GREP_FLAGS="-IinE"
    [ "$QUIET" -eq 1 ] && GREP_FLAGS="-IilE"
    HITS=$(printf '%s\n' "$FILES" | tr '\n' '\0' |
      xargs -0 grep "$GREP_FLAGS" -e "$PATTERN" 2>/dev/null)
    ;;
esac

if [ -n "$HITS" ]; then
  echo "BLOCKED: client-identifying content found." >&2
  # shellcheck disable=SC2001 # sed indents every line of a multi-line value
  echo "$HITS" | sed 's/^/  /' >&2
  echo >&2
  if [ "$QUIET" -eq 1 ]; then
    echo "Re-run locally without --quiet to see the term and where it is." >&2
  else
    echo "Replace with a placeholder (Acme, Globex, PROJ-123, acme-platform)." >&2
  fi
  if [ "$MODE" = "--messages" ] || [ "$MODE" = "--message" ]; then
    echo "For a message, describe the shape of the change instead of the party:" >&2
    echo "  bad   fix(api): stop importing Acme Ltd invoices" >&2
    echo "  good  fix(api): stop importing invoices billed to another tenant" >&2
  fi
  if [ "$MODE" = "--history" ]; then
    echo "Committed already: fixing the working tree is not enough. The blob" >&2
    echo "stays in history until it is rewritten." >&2
  fi
  exit 1
fi

echo "check-no-client-content: clean (${MODE#--})"
