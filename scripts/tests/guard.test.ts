import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let cwd: string;
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });
const write = (path: string, body: string) =>
  writeFileSync(join(cwd, path), body);
const guard = (...args: string[]) =>
  spawnSync(
    "bash",
    [join(import.meta.dir, "../check-no-client-content.sh"), ...args],
    { cwd },
  ).status;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "qa-guard-"));
  git("init", "-q");
  mkdirSync(join(cwd, "scripts"));
  write("scripts/client-terms.txt", "ExampleWord\n");
});
afterEach(() => rmSync(cwd, { force: true, recursive: true }));

test("a staged path with spaces is checked from the index", () => {
  write("two words.txt", "ExampleWord");
  git("add", "two words.txt");
  write("two words.txt", "clean");
  expect(guard("--staged")).toBe(1);
});

test("history finds an early match in a large blob", () => {
  write("large", "ExampleWord\n" + "x\n".repeat(2_000_000));
  git("add", "large");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "fixture",
  );
  expect(guard("--history")).toBe(1);
});

test("history passes a large binary blob with no match", () => {
  writeFileSync(
    join(cwd, "image.bin"),
    Buffer.concat([Buffer.from([0]), Buffer.alloc(4_000_000, 120)]),
  );
  git("add", "image.bin");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "fixture",
  );
  expect(guard("--history")).toBe(0);
});

test("formatting cannot stage unrelated edits", () => {
  write("x.ts", "const x = 1;");
  git("add", "x.ts");
  write("x.ts", "const x = 2;");
  write(
    "bunx",
    '#!/bin/sh\nif [ "$2" = --stdin ]; then cat >/dev/null; fi\nexit 0\n',
  );
  chmodSync(join(cwd, "bunx"), 0o755);
  const result = spawnSync(
    "bash",
    [join(import.meta.dir, "../pre-commit-eslint.sh")],
    {
      cwd,
      env: { ...process.env, PATH: `${cwd}:${process.env.PATH}` },
    },
  );
  expect(git("show", ":x.ts")).toBe("const x = 1;");
  expect(result.status).toBe(0);
});

test("message matching ignores case", () => {
  write("msg", "exampleword");
  expect(guard("--message", "msg")).toBe(1);
});

test("scan errors are not clean results", () => {
  expect(guard("--messages", "missing-ref")).toBe(2);
  write("scripts/client-terms.txt", "[\n");
  write("msg", "test");
  expect(guard("--message", "msg")).toBe(2);
});

test("non-executable hooks are not live", () => {
  git("config", "core.hooksPath", ".githooks");
  mkdirSync(join(cwd, ".githooks"));
  for (const name of ["pre-commit", "commit-msg"]) {
    write(".githooks/" + name, "#!/bin/sh\n");
    chmodSync(join(cwd, ".githooks", name), 0o644);
  }
  const check = spawnSync(
    process.execPath,
    [join(import.meta.dir, "../hooks.ts")],
    { cwd },
  );
  expect(check.status).toBe(1);
});
