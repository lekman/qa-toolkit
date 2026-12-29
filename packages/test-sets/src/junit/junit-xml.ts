import type { CaseOutcome, JunitCase, JunitSummary } from "./types";

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  quot: '"',
};

/** Replaces XML entities and character references. */
const decode = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, ref: string) => {
    if (ref.startsWith("#x"))
      return String.fromCodePoint(parseInt(ref.slice(2), 16));
    if (ref.startsWith("#"))
      return String.fromCodePoint(parseInt(ref.slice(1), 10));
    return ENTITIES[ref] ?? whole;
  });

const escape = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The attributes of a start tag's text, such as `testcase name="a" time="1"`. */
const attributes = (tag: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    out.set(m[1] as string, decode(m[2] ?? m[3] ?? ""));
  }
  return out;
};

/** Literal sections whose text is never markup: comments, CDATA and processing instructions. */
const LITERALS: readonly (readonly [string, string])[] = [
  ["<!--", "-->"],
  ["<![CDATA[", "]]>"],
  ["<?", "?>"],
];

/**
 * The text with every literal section blanked to spaces of the same length,
 * so offsets still point into the original text. A linear scan, so a long or
 * unterminated section cannot make it slow.
 */
const blankLiterals = (text: string): string => {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    const literal = LITERALS.find(([opener]) => text.startsWith(opener, lt));
    if (literal === undefined) {
      out += text.slice(i, lt + 1);
      i = lt + 1;
      continue;
    }
    const closer = text.indexOf(literal[1], lt + literal[0].length);
    const stop = closer < 0 ? text.length : closer + literal[1].length;
    out += text.slice(i, lt) + " ".repeat(stop - lt);
    i = stop;
  }
  return out + text.slice(i);
};

/** The index of the `>` that ends the start tag at `from`, outside quoted values, or -1. */
const tagEnd = (markup: string, from: number): number => {
  let quote: string | undefined;
  for (let i = from; i < markup.length; i++) {
    const c = markup[i];
    if (quote !== undefined) {
      if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
};

/** Whether `<name` at `at` opens that element, rather than a longer name. */
const opensAt = (markup: string, at: number, name: string): boolean =>
  /[\s/>]/.test(markup[at + name.length + 1] ?? "");

/** The offset of the closing tag that balances the element opened before `from`, or -1. */
const closingTag = (markup: string, name: string, from: number): number => {
  const open = `<${name}`;
  const close = `</${name}>`;
  let depth = 1;
  // Each offset is searched again only after its tag is consumed, so the scan
  // stays linear in the length of the text.
  let nextOpen = markup.indexOf(open, from);
  let nextClose = markup.indexOf(close, from);
  while (nextClose >= 0) {
    if (nextOpen >= 0 && nextOpen < nextClose) {
      const end = tagEnd(markup, nextOpen);
      if (end < 0) return -1;
      if (opensAt(markup, nextOpen, name) && markup[end - 1] !== "/") depth++;
      nextOpen = markup.indexOf(open, end + 1);
      if (nextClose <= end) nextClose = markup.indexOf(close, end + 1);
      continue;
    }
    depth--;
    if (depth === 0) return nextClose;
    const after = nextClose + close.length;
    nextClose = markup.indexOf(close, after);
    if (nextOpen >= 0 && nextOpen < after)
      nextOpen = markup.indexOf(open, after);
  }
  return -1;
};

/**
 * Every element named `name`, as its start tag's text and its body. With
 * `nested`, elements inside another element of the same name are listed too;
 * without it, only the outermost ones, each with its whole body.
 */
const elements = (
  text: string,
  name: string,
  nested = false,
): {
  at: number;
  body: string;
  closed: boolean;
  stop: number;
  tag: string;
}[] => {
  const found: {
    at: number;
    body: string;
    closed: boolean;
    stop: number;
    tag: string;
  }[] = [];
  const markup = blankLiterals(text);
  const open = `<${name}`;
  let i = markup.indexOf(open);
  while (i >= 0) {
    const end = tagEnd(markup, i);
    if (end < 0) break;
    if (!opensAt(markup, i, name)) {
      i = markup.indexOf(open, i + 1);
      continue;
    }
    const tag = text.slice(i + 1, end);
    if (tag.endsWith("/")) {
      found.push({
        at: i,
        body: "",
        closed: true,
        stop: end,
        tag: tag.slice(0, -1),
      });
      i = markup.indexOf(open, end);
      continue;
    }
    const close = closingTag(markup, name, end + 1);
    const stop = close < 0 ? text.length : close;
    found.push({
      at: i,
      body: text.slice(end + 1, stop),
      closed: false,
      stop,
      tag,
    });
    i = markup.indexOf(open, nested ? end : stop);
  }
  return found;
};

/** A number attribute, or `undefined`. */
const num = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const n = Number(value.replace(/,/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Reads and merges JUnit XML, the report format every supported runner can
 * write, for tests that have no qualify evidence.
 */
export class JunitXml {
  /** The test cases of a report, each with the suite that holds it. */
  static cases(text: string): JunitCase[] {
    const suites = elements(text, "testsuite", true).map((s) => ({
      at: s.at,
      name: attributes(s.tag).get("name") ?? "",
      stop: s.stop,
    }));
    return elements(text, "testcase").map((c) => {
      const attrs = attributes(c.tag);
      let outcome: CaseOutcome = "pass";
      let message: string | undefined;
      for (const [kind, as] of [
        ["failure", "fail"],
        ["error", "error"],
        ["skipped", "skip"],
      ] as const) {
        const child = elements(c.body, kind)[0];
        if (child === undefined) continue;
        outcome = as;
        const text = decode(
          child.body.replace(/<!\[CDATA\[|\]\]>/g, ""),
        ).trim();
        message =
          attributes(child.tag).get("message") ??
          (text.length > 0 ? text : undefined);
        break;
      }
      // The innermost suite that holds the case.
      const suite =
        suites.filter((s) => s.at < c.at && c.at < s.stop).pop()?.name ?? "";
      const time = num(attrs.get("time"));
      const line = num(attrs.get("line"));
      const classname = attrs.get("classname");
      const file = attrs.get("file");
      return {
        name: attrs.get("name") ?? "",
        outcome,
        suite,
        ...(classname === undefined ? {} : { classname }),
        ...(file === undefined ? {} : { file }),
        ...(line === undefined ? {} : { line }),
        ...(message === undefined ? {} : { message }),
        ...(time === undefined ? {} : { time }),
      };
    });
  }

  /**
   * One report from several: every `<testsuite>` of each, under one
   * `<testsuites>` with the totals.
   */
  static merge(reports: readonly string[]): string {
    const suites = reports.flatMap((r) =>
      elements(r, "testsuite").map((s) =>
        s.closed ? `<${s.tag}/>` : `<${s.tag}>${s.body}</testsuite>`,
      ),
    );
    const total = JunitXml.summary(reports.flatMap((r) => JunitXml.cases(r)));
    const head = `<testsuites tests="${total.tests}" failures="${total.failures}" errors="${total.errors}" skipped="${total.skipped}" time="${total.time.toFixed(3)}">`;
    return `<?xml version="1.0" encoding="UTF-8"?>\n${head}\n${suites.map((s) => `  ${s}`).join("\n")}\n</testsuites>\n`;
  }

  /** A suite element for a set that left no report, so the merged report still names it. */
  static missing(name: string, reason: string): string {
    return `<testsuite name="${escape(name)}" tests="1" failures="0" errors="1" skipped="0"><testcase name="${escape(name)}"><error message="${escape(reason)}"/></testcase></testsuite>`;
  }

  /** The counts over some test cases. */
  static summary(cases: readonly JunitCase[]): JunitSummary {
    return {
      errors: cases.filter((c) => c.outcome === "error").length,
      failures: cases.filter((c) => c.outcome === "fail").length,
      skipped: cases.filter((c) => c.outcome === "skip").length,
      tests: cases.length,
      time: cases.reduce((t, c) => t + (c.time ?? 0), 0),
    };
  }
}
