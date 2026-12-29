import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) =>
  readFileSync(join(import.meta.dir, "../..", path), "utf8");

test("sample IDs in the extension guide have a valid area", () => {
  expect(read("packages/qualify-vscode/README.md")).not.toMatch(
    /(?:IQ|OQ|PQ|IU)-[A-Z]-\d{3}/,
  );
});

test("the guides name both set tools and the skipped checks", () => {
  for (const name of ["qa", "test-sets"])
    expect(read("README.md")).toContain(`packages/${name}/README.md`);
  expect(read("packages/README.md")).toContain("cucumber-js");
  expect(read("scripts/README.md")).toContain("Dependabot");
  expect(read("scripts/README.md")).toContain("fork");
});
