import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "qa-cli-"));
});
afterEach(() => rmSync(cwd, { force: true, recursive: true }));

const run = (sets: string, ...args: string[]) => {
  writeFileSync(join(cwd, "qa.yaml"), `version: 1\nsets:\n${sets}`);
  const cli = join(import.meta.dir, "../../src/cli/cli.ts");
  return spawnSync(process.execPath, [cli, "run", ...args], { cwd }).status;
};

test("a partial plan fails before running any command", () => {
  expect(
    run(`
  - { name: first, level: unit, runner: pytest, paths: ["."], command: "false" }
  - { name: other, level: unit, runner: pytest, paths: [missing] }
`),
  ).toBe(2);
});

test("changed includes a quoted non-ASCII file", () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  git("config", "core.quotePath", "true");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "initial",
  );
  mkdirSync(join(cwd, "app"));
  writeFileSync(join(cwd, "app/café.py"), "");
  expect(
    run(
      `
  - { name: app, level: unit, runner: pytest, paths: [app], command: "false" }
`,
      "--changed",
      "--base",
      "HEAD",
    ),
  ).toBe(1);
});
