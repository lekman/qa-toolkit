# scripts

Repository-level checks. Not published, not part of any plugin: these guard
this repo itself.

## Keeping Client Content Out of a Public Repo

This repo is public and is written while doing client work. A client name, one
of their repository names, a ticket key or a meeting title reaching it is a
confidentiality problem, and the value of catching it is entirely in _when_.

Three moments, three commands:

| When                 | Command                                        | Scans                                |
| -------------------- | ---------------------------------------------- | ------------------------------------ |
| Every commit         | automatic, via the hook                        | the staged content                   |
| While working        | `scripts/check-no-client-content.sh`           | tracked **and** untracked files      |
| Before trusting main | `scripts/check-no-client-content.sh --history` | every blob in every reachable commit |

Install the hook once per clone:

```bash
scripts/install-hooks.sh
```

It points `core.hooksPath` at [.githooks](../.githooks/pre-commit), so the hook
is version-controlled rather than sitting unshared in `.git/hooks` waiting to
be lost on the next clone.

### The Term List Is Local, on Purpose

Terms live in `scripts/client-terms.txt`, one extended-regex per line, and that
file is **gitignored**. A committed list of client names would be exactly the
leak the check exists to prevent. Start from
[client-terms.example.txt](client-terms.example.txt), which ships with none.

No list means the check skips and prints why. A contributor who works with no
clients is never blocked.

CI is the exception. Its `leak-guard` job writes the list from the
`CLIENT_TERMS` repository secret. If the secret is missing, the job warns and
skips the check for Dependabot and pull requests from a fork. It fails for
other runs. See
[docs/CONTRIBUTING.md](../docs/CONTRIBUTING.md) for how the secret is set.

### Why All Three Modes Exist

Each of the first two was added after the mode before it let something through:

- **Working-tree mode** first scanned `git ls-files`, which is tracked files
  only. A brand-new file is untracked until it is staged, which is exactly when
  a leak is most likely, so it reported "clean" for a file it had never opened.
  It now scans tracked and untracked-but-not-ignored together.
- **Staged mode** reads staged _content_ with `git show :file`, not the file on
  disk. A partially staged file differs from its working copy, and the commit
  records the staged version.
- **History mode** exists because a working tree going clean does not clean the
  history behind it. A fix commit corrects the tip and leaves the earlier blob
  exactly where it was: still published, still fetchable. Only a history
  rewrite removes it.

Run `--history` before assuming the published repo is clean. It is the check
that answers the question people actually mean.

### When a Check Fails Instead of Passing

These errors exit 2 instead of reporting clean:

- a term list that is not a valid extended regex, in every mode;
- a revision range for `--messages` that git cannot list;
- a staged file (`--staged`) or a history blob (`--history`) git cannot read.

Working-tree mode does not yet tell an unreadable file from a file with no
match, so a file it cannot read can still leave it reporting clean.

Terms match without regard to case in every mode, the commit message
included. Staged paths are read with NUL separators, so names with spaces,
renames and non-ASCII names are all scanned.

### ESLint at Commit Time

[pre-commit-eslint.sh](pre-commit-eslint.sh) fixes and re-stages a staged
TypeScript or ESM file only when the whole file is staged. A partially staged
file is linted from the index without fixes, so the hook never stages an edit
the author left out. Its lint errors block the commit.

`bun run hooks` reports a local hook as live only when `core.hooksPath`
points at this repository's `.githooks` and the hook file is executable. A
Trunk hook is live when Trunk owns `core.hooksPath` and fires that hook; its
file permissions are Trunk's to manage and are not checked.
`scripts/install-hooks.sh` stops when it cannot make the hooks executable.

`scripts/release.ts` stops when the registry lookup fails for any reason other
than "not found" (`E404`), rather than treating the package as new.
