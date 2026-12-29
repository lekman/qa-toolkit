import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeFiles } from "../../src/system";

test("reset preserves the project and unrelated contents", async () => {
  const root = await mkdtemp(join(tmpdir(), "qa-reset-"));
  try {
    const files = new NodeFiles();
    const config = join(root, "qa.yaml");
    await writeFile(config, "project");
    await expect(files.reset(root)).rejects.toThrow();
    expect(await readFile(config, "utf8")).toBe("project");
    const out = join(root, "results");
    await files.reset(out);
    await writeFile(join(out, "old.xml"), "old");
    await files.reset(out);
    await expect(readFile(join(out, "old.xml"))).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
