import { describe, expect, test } from "bun:test";

import { JunitXml } from "../../src";

const VITEST = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="4" failures="1" errors="0" time="0.5">
  <testsuite name="src/a.test.ts" timestamp="x" hostname="h" tests="4" failures="1" errors="0" skipped="1" time="0.5">
    <testcase classname="src/a.test.ts" name="adds &amp; keeps" time="0.1" file="src/a.test.ts" line="3">
    </testcase>
    <testcase classname="src/a.test.ts" name="fails" time="0.2">
      <failure message="expected 1 to be 2" type="AssertionError"><![CDATA[AssertionError: expected 1 to be 2
    at src/a.test.ts:9]]></failure>
    </testcase>
    <testcase classname="src/a.test.ts" name="skips" time="0">
      <skipped/>
    </testcase>
    <testcase classname="src/a.test.ts" name="throws" time="1,000.5"><error>TypeError: &lt;boom&gt; &#65;&#x42;</error></testcase>
  </testsuite>
</testsuites>
`;

const PYTEST = `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" errors="0" failures="0" skipped="0" tests="1"><testcase classname="tests.test_a" name="test_a" time="0.01" /></testsuite></testsuites>`;

describe("JunitXml", () => {
  test("reads every case with its outcome, message, suite, file and line", () => {
    const cases = JunitXml.cases(VITEST);
    expect(cases).toEqual([
      {
        classname: "src/a.test.ts",
        file: "src/a.test.ts",
        line: 3,
        name: "adds & keeps",
        outcome: "pass",
        suite: "src/a.test.ts",
        time: 0.1,
      },
      {
        classname: "src/a.test.ts",
        message: "expected 1 to be 2",
        name: "fails",
        outcome: "fail",
        suite: "src/a.test.ts",
        time: 0.2,
      },
      {
        classname: "src/a.test.ts",
        name: "skips",
        outcome: "skip",
        suite: "src/a.test.ts",
        time: 0,
      },
      {
        classname: "src/a.test.ts",
        message: "TypeError: <boom> AB",
        name: "throws",
        outcome: "error",
        suite: "src/a.test.ts",
        time: 1000.5,
      },
    ]);
    expect(JunitXml.cases(PYTEST)).toEqual([
      {
        classname: "tests.test_a",
        name: "test_a",
        outcome: "pass",
        suite: "pytest",
        time: 0.01,
      },
    ]);
  });

  test("reads nothing from text that is not JUnit XML, and stops at a broken tag", () => {
    expect(JunitXml.cases("not xml")).toEqual([]);
    expect(JunitXml.cases("<testcase name='a'")).toEqual([]);
    expect(JunitXml.cases("<testcases/><testcase name='a'/>")).toEqual([
      { name: "a", outcome: "pass", suite: "" },
    ]);
  });

  test("summarises", () => {
    expect(JunitXml.summary(JunitXml.cases(VITEST))).toEqual({
      errors: 1,
      failures: 1,
      skipped: 1,
      tests: 4,
      time: 1000.8,
    });
  });

  test("merges reports under one testsuites element with the totals", () => {
    const merged = JunitXml.merge([
      VITEST,
      PYTEST,
      JunitXml.missing("e2e <web>", 'exited "1"'),
    ]);
    expect(merged).toStartWith(
      '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites tests="6" failures="1" errors="2" skipped="1"',
    );
    expect(
      JunitXml.cases(merged).map((c) => `${c.suite}/${c.name}/${c.outcome}`),
    ).toEqual([
      "src/a.test.ts/adds & keeps/pass",
      "src/a.test.ts/fails/fail",
      "src/a.test.ts/skips/skip",
      "src/a.test.ts/throws/error",
      "pytest/test_a/pass",
      "e2e <web>/e2e <web>/error",
    ]);
  });
});

test("comments and CDATA are not test results", () => {
  const xml =
    '<testsuite><!--<testcase name="ghost"/>-->' +
    '<testcase name="real"><system-out><![CDATA[<failure/>]]></system-out></testcase></testsuite>';
  expect(JunitXml.cases(xml)).toEqual([
    { name: "real", suite: "", outcome: "pass" },
  ]);
  expect(JunitXml.merge([xml])).toContain("<![CDATA[<failure/>]]>");
});

test("nested suites retain both closing tags and all cases", () => {
  const suite =
    '<testsuite><testsuite><testcase name="a"/></testsuite><testcase name="b"/></testsuite>';
  const merged = JunitXml.merge([suite]);
  expect(merged).toContain(suite);
  expect(JunitXml.cases(merged)).toHaveLength(2);
});

test("a quoted > in a nested suite's name does not end its tag", () => {
  const suite =
    '<testsuite name="outer"><testsuite name="a > b"/><testcase name="c"/></testsuite>';
  const merged = JunitXml.merge([suite]);
  expect(merged).toContain(suite);
  expect(merged.match(/<\/testsuite>/g)).toHaveLength(1);
});

test("a case belongs to the innermost suite that holds it", () => {
  const xml =
    '<testsuite name="outer"><testsuite name="A"><testcase name="a"/></testsuite>' +
    '<testsuite name="B"><testcase name="b"/></testsuite><testcase name="c"/></testsuite>';
  expect(JunitXml.cases(xml).map((c) => `${c.suite}/${c.name}`)).toEqual([
    "A/a",
    "B/b",
    "outer/c",
  ]);
});

test("many unterminated literal openers are read in linear time", () => {
  const started = performance.now();
  expect(JunitXml.cases("<!--".repeat(50_000))).toEqual([]);
  expect(JunitXml.cases("<![CDATA[".repeat(50_000))).toEqual([]);
  expect(performance.now() - started).toBeLessThan(2_000);
});

test("many self-closing nested suites are merged in linear time", () => {
  const xml = `<testsuite name="outer">${'<testsuite name="x"/>'.repeat(20_000)}</testsuite>`;
  const started = performance.now();
  expect(JunitXml.merge([xml])).toContain(xml);
  expect(performance.now() - started).toBeLessThan(2_000);
});
