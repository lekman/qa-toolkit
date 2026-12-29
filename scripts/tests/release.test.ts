import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a registry error stops the release before building", () => {
  const cwd = mkdtempSync(join(tmpdir(), "release-"));
  try {
    mkdirSync(join(cwd, "scripts"));
    mkdirSync(join(cwd, "packages/sample"), { recursive: true });
    copyFileSync(
      join(import.meta.dir, "../release.ts"),
      join(cwd, "scripts/release.ts"),
    );
    writeFileSync(
      join(cwd, "packages/sample/package.json"),
      '{"name":"sample","version":"1.0.0"}',
    );
    writeFileSync(
      join(cwd, "npm"),
      `#!/bin/sh
if [ "$1" = --version ]; then echo 11; exit 0; fi
echo EAI_AGAIN >&2
exit 1
`,
      { mode: 0o755 },
    );
    const result = spawnSync(
      process.execPath,
      ["scripts/release.ts", "--dry-run"],
      {
        cwd,
        encoding: "utf8",
        env: { PATH: cwd },
      },
    );
    expect(result.stdout).not.toContain("first publish");
    expect(result.stderr).toContain("EAI_AGAIN");
    expect(result.status).toBe(1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
