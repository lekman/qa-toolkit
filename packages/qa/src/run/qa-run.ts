import type { JunitSummary } from "@lekman/test-sets";

import { CommandLines, JunitXml } from "@lekman/test-sets";
import { basename, dirname, join } from "node:path";

import type { PlannedRun } from "../plan";
import type { RunPorts } from "./interfaces";
import type {
  QualifySummary,
  RunOptions,
  RunOutcome,
  SetResult,
} from "./types";

/** Files changed this long before a command started still count, for clock skew. */
const SKEW_MS = 2000;
const NONE: JunitSummary = {
  errors: 0,
  failures: 0,
  skipped: 0,
  tests: 0,
  time: 0,
};

/** A basename glob, such as `TEST-*.xml`, as a regular expression. */
const nameGlob = (glob: string): RegExp =>
  new RegExp(
    `^${glob
      .split("*")
      .map((p) => p.replace(/[.+?^$(){}|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  );

/**
 * Runs a plan: each command in turn, then reads its JUnit XML or merges its
 * qualify evidence, and writes one merged JUnit report and a summary.
 */
export class QaRun {
  /** Runs every planned command and reads its results. */
  static async execute(
    runs: readonly PlannedRun[],
    options: RunOptions,
    ports: RunPorts,
  ): Promise<RunOutcome> {
    if (options.dryRun) {
      for (const run of runs) QaRun.announce(run, ports);
      return { exitCode: 0, results: [] };
    }
    await ports.files.reset(options.out);
    const results: SetResult[] = [];
    const reports: string[] = [];
    for (const run of runs) {
      QaRun.announce(run, ports);
      // Some runners, such as bun test, do not create the report's folder.
      await ports.files.mkdir(
        run.format === "junit-xml" ? dirname(run.results) : run.results,
      );
      const before = new Map<string, string>();
      if (run.format === "junit-xml") {
        const paths = run.results.includes("*")
          ? await ports.files.list(dirname(run.results), 0)
          : [run.results];
        for (const path of paths) {
          const revision = await ports.files.revision(path);
          if (revision !== undefined) before.set(path, revision);
        }
      }
      const started = ports.clock();
      const exitCode = await ports.process.run(run.command, {
        cwd: run.cwd,
        env: run.env,
      });
      const durationMs = ports.clock() - started;
      const base = {
        durationMs,
        exitCode,
        folder: run.folder,
        set: run.set.name,
      };
      const result =
        run.format === "junit-xml"
          ? await QaRun.junit(
              run,
              base,
              started - SKEW_MS,
              ports,
              reports,
              before,
            )
          : await QaRun.qualify(run, base, options, ports);
      results.push(result);
    }
    if (reports.length > 0) {
      await ports.files.write(
        join(options.out, "junit.xml"),
        JunitXml.merge(reports),
      );
    }
    await ports.files.write(
      join(options.out, "summary.json"),
      `${JSON.stringify({ results }, null, 2)}\n`,
    );
    return {
      exitCode: results.some((r) => r.status !== "pass") ? 1 : 0,
      results,
    };
  }

  /** The counts and verdict of a qualify run file, or `undefined` when it is not one. */
  static runFileSummary(
    text: string | undefined,
    runId?: string,
    level?: string,
  ): QualifySummary | undefined {
    if (text === undefined) return undefined;
    try {
      const doc = JSON.parse(text) as {
        kind?: string;
        run?: { id?: string };
        tests?: { level: string }[];
        summary?: QualifySummary;
      };
      if (runId !== undefined && doc.run?.id !== runId) return undefined;
      if (
        level !== undefined &&
        doc.summary?.verdict === "pass" &&
        !doc.tests?.some((test) => test.level === level)
      )
        return undefined;
      return doc.kind === "run" ? doc.summary : undefined;
    } catch {
      return undefined;
    }
  }

  private static announce(run: PlannedRun, ports: RunPorts): void {
    const env = Object.entries(run.env)
      .map(([k, v]) => `${k}=${v} `)
      .join("");
    ports.log(`\n▶ ${run.set.name} (${run.folder}): ${env}${run.command}`);
  }

  private static async junit(
    run: PlannedRun,
    base: Omit<SetResult, "results" | "status" | "summary">,
    sinceMs: number,
    ports: RunPorts,
    reports: string[],
    before: ReadonlyMap<string, string>,
  ): Promise<SetResult> {
    const files = run.results.includes("*")
      ? (await ports.files.list(dirname(run.results), sinceMs)).filter((f) =>
          nameGlob(basename(run.results)).test(basename(f)),
        )
      : [run.results];
    const texts: string[] = [];
    const current: string[] = [];
    for (const file of files) {
      if (
        before.has(file) &&
        before.get(file) === (await ports.files.revision(file))
      )
        continue;
      const text = await ports.files.read(file);
      if (text !== undefined) {
        current.push(file);
        texts.push(text);
      }
    }
    const summary = JunitXml.summary(texts.flatMap((t) => JunitXml.cases(t)));
    if (summary.tests === 0) {
      const note = `the command exited with ${base.exitCode ?? "no code"} and left no JUnit XML at ${run.results}`;
      reports.push(
        `<testsuites>${JunitXml.missing(`${run.set.name} (${run.folder})`, note)}</testsuites>`,
      );
      return { ...base, note, results: [], status: "fail", summary: NONE };
    }
    reports.push(...texts);
    const failed = base.exitCode !== 0 || summary.failures + summary.errors > 0;
    if (base.exitCode !== 0 && summary.failures + summary.errors === 0) {
      reports.push(
        JunitXml.missing(
          `${run.set.name} (${run.folder})`,
          `the command exited with ${base.exitCode ?? "no code"}`,
        ),
      );
    }
    return {
      ...base,
      results: current,
      status: failed ? "fail" : "pass",
      summary,
      ...(base.exitCode !== 0 && summary.failures + summary.errors === 0
        ? { note: `the command exited with ${base.exitCode ?? "no code"}` }
        : {}),
    };
  }

  private static async qualify(
    run: PlannedRun,
    base: Omit<SetResult, "results" | "status" | "summary">,
    options: RunOptions,
    ports: RunPorts,
  ): Promise<SetResult> {
    const q = (s: string): string => CommandLines.quote(s, options.platform);
    const runFile = join(run.results, "test-evidence.json");
    const merged = await ports.process.run(
      `${options.qualify} merge --evidence-dir ${q(run.results)} --out ${q(runFile)}`,
      { cwd: options.root, env: {} },
    );
    if (merged !== 0 && merged !== 1 && merged !== 3) {
      const note = `qualify merge exited with ${merged ?? "no code"}`;
      return { ...base, note, results: [], status: "fail", summary: NONE };
    }
    const text = await ports.files.read(runFile);
    const summary = QaRun.runFileSummary(
      text,
      run.env.QUALIFY_RUN_ID,
      run.set.level,
    );
    if (summary === undefined) {
      const note =
        text === undefined
          ? `qualify merge exited with ${merged ?? "no code"} and wrote no run file`
          : `no matching run file for ${run.set.level} in ${runFile}`;
      return { ...base, note, results: [], status: "fail", summary: NONE };
    }
    let report: string | undefined;
    let reportError: string | undefined;
    if (options.report) {
      const pdf = join(
        options.out,
        "reports",
        `${run.set.name}-${run.slug}.pdf`,
      );
      const drawn = await ports.process.run(
        `${options.qualify} report ${q(runFile)} --pdf ${q(pdf)}`,
        {
          cwd: options.root,
          env: {},
        },
      );
      if (drawn === 0) report = pdf;
      else
        reportError = `qualify report exited with ${drawn ?? "no code"} for ${pdf}`;
    }
    const pass =
      !reportError &&
      merged === 0 &&
      base.exitCode === 0 &&
      summary.verdict === "pass";
    return {
      ...base,
      results: [runFile],
      status: pass ? "pass" : "fail",
      summary: {
        errors: summary.error,
        failures: summary.fail,
        skipped: summary.skip,
        tests: summary.total,
        time: base.durationMs / 1000,
      },
      ...(summary.verdict === "pass"
        ? {}
        : { note: `verdict ${summary.verdict}` }),
      ...(reportError === undefined ? {} : { note: reportError }),
      ...(report === undefined ? {} : { report }),
    };
  }
}
