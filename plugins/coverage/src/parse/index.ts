import { Refusal, type Report } from "../model.ts";
import type { Resolver } from "../paths.ts";
import { parseCobertura } from "./cobertura.ts";
import { parseGo } from "./go.ts";
import { parseJson } from "./json.ts";
import { parseLcov } from "./lcov.ts";

/** Reads a coverage report of any supported format; the format is found from the content. */
export function parseReport(text: string, paths: Resolver): Report {
  const head = text.trimStart();
  const resolve = (name: string) => paths.resolve(name);
  let report: Report | undefined;
  if (head.startsWith("mode:")) report = { format: "go", files: parseGo(head, resolve) };
  else if (/^(TN:|SF:)/mu.test(head.slice(0, 4000)))
    report = { format: "lcov", files: parseLcov(head, resolve) };
  else if (head.startsWith("<")) {
    if (!/<coverage[\s>]/u.test(head.slice(0, 4000)))
      throw new Refusal("That XML is not a Cobertura coverage report.");
    report = { format: "cobertura", files: parseCobertura(head, paths) };
  } else if (head.startsWith("{")) {
    let data: unknown;
    try {
      data = JSON.parse(head);
    } catch {
      throw new Refusal("That file looks like JSON but does not parse.");
    }
    report = parseJson(data, resolve);
  }
  if (!report)
    throw new Refusal(
      "Not a known coverage report. Supported: lcov, Cobertura XML, Istanbul json-summary and coverage-final, Go cover profiles and coverage.py json.",
    );
  if (report.files.length === 0) throw new Refusal(`The ${report.format} report names no files.`);
  return report;
}
