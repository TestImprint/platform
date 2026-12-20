import { createHash } from "node:crypto";
import { basename, isAbsolute, relative, sep } from "node:path";
import type { TestCase, TestResult } from "@playwright/test/reporter";

type Status = Exclude<TestResult["status"], "interrupted"> | "error";
type Attempt = {
  status: "passed" | "failed" | "error";
  duration: number;
  message?: string;
  type?: string;
};

export class ReportError extends Error {}

// The API bounds text fields by UTF-8 byte length, including multibyte titles.
function clip(text: string, bytes: number): string {
  if (Buffer.byteLength(text) <= bytes) return text;
  const buf = Buffer.from(text);
  let end = bytes - 3;
  while ((buf[end] & 0xc0) === 0x80) end--;
  return buf.toString("utf8", 0, end) + "…";
}

function relativeFile(root: string, path: string): string {
  const file = isAbsolute(path) ? relative(root, path) : path;
  // Do not publish local directory names outside the Playwright test root.
  return (isAbsolute(file) || file.startsWith(".." + sep) ? basename(file) : file)
    .split(sep).join("/");
}

function attempt(result: TestResult, diagnostics: boolean): Attempt | undefined {
  // The report format has no skipped attempt. The top-level status still records skips.
  if (result.status === "skipped") return;
  const status = result.status === "interrupted" || result.status === "timedOut" ? "error" : result.status;
  return {
    status,
    duration: result.duration,
    type: status === "error" ? result.status : undefined,
    message: diagnostics && result.error?.message ? clip(result.error.message, 32768) : undefined,
  };
}

function finalResult(test: TestCase, result: TestResult, root: string, diagnostics: boolean) {
  const status: Status = result.status === "interrupted" ? "error" : result.status;
  const failure = status !== "passed" && status !== "skipped";
  const project = test.parent.project()?.name;
  const label = [project, test.repeatEachIndex ? "repeat " + (test.repeatEachIndex + 1) : ""].filter(Boolean).join(" · ");
  // An assertion may be caught and handled. A passing result may not contain
  // failed diagnostic steps, and retries must not reuse earlier failed steps.
  const steps = diagnostics ? result.steps
    .filter(s => (s.category === "test.step" || s.category === "expect") && (failure || !s.error))
    .map(s => ({
      title: clip(s.title, 2000),
      status: s.error ? "failed" : "passed",
      duration: Math.max(0, s.duration),
      errorMessage: s.error?.message && clip(s.error.message, 32768),
    })) : [];
  if (steps.length > 500) throw new ReportError("Over 500 diagnostic steps in one test. Disable diagnostics or reduce the steps.");
  return {
    title: clip(test.title, 2000),
    classname: label ? clip(label, 2000) : undefined,
    file: clip(relativeFile(root, test.location.file), 4096),
    line: test.location.line,
    status,
    duration: result.duration,
    errorMessage: diagnostics && failure && result.error?.message ? clip(result.error.message, 32768) : undefined,
    errorStack: diagnostics && failure && result.error?.stack ? clip(result.error.stack, 32768) : undefined,
    retries: result.retry,
    steps,
  };
}

type Entry = {
  final: ReturnType<typeof finalResult>;
  attempts: Map<number, Attempt | undefined>;
};

export class Results {
  private readonly tests = new Map<string, Entry>();
  constructor(private readonly destination: string, private readonly diagnostics: boolean) {}

  add(test: TestCase, result: TestResult, root: string) {
    // Playwright's ID includes file, suite path, test and project. Include the
    // destination as TestImprint matches external tests across the whole workspace.
    const identity = [this.destination, test.parent.project()?.name, test.id, test.repeatEachIndex];
    const testId = "pw:" + createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    const entry = this.tests.get(testId);
    if (!entry && this.tests.size >= 1000) {
      throw new ReportError("Over 1,000 tests. Split the run into shards with distinct report IDs.");
    }
    if (result.retry >= 100) throw new ReportError("Over 100 attempts for one test. Reduce the retry limit.");
    const attempts = entry?.attempts ?? new Map<number, Attempt | undefined>();
    attempts.set(result.retry, attempt(result, this.diagnostics));
    if (!entry || result.retry >= entry.final.retries) {
      this.tests.set(testId, { attempts, final: finalResult(test, result, root, this.diagnostics) });
    }
  }

  collect() {
    let steps = 0;
    // Workers may finish in any order. A replay of the same events should
    // produce the same payload for the server's report-ID conflict check.
    return [...this.tests.keys()].sort().map(testId => {
      const { final, attempts } = this.tests.get(testId)!;
      steps += Math.max(1, final.steps.length);
      if (steps > 20_000) throw new ReportError("Over 20,000 imported steps. Split the run or disable diagnostics.");
      const history = [...attempts.entries()].sort(([a], [b]) => a - b)
        .flatMap(([, value]) => value ? [value] : []);
      return { testId, ...final, attempts: attempts.size > 1 && history.length ? history : undefined };
    });
  }
}
