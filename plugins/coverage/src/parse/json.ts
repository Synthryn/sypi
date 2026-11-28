import { Files, type FileCoverage, type Format, type Stats } from "../model.ts";

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const stats = (value: unknown): Stats => {
  const o = isObj(value) ? value : {};
  return { total: num(o["total"]), covered: num(o["covered"]) };
};

/** Istanbul `coverage-summary.json`: totals per file and no line detail. */
function summary(data: Obj, resolve: (name: string) => string): FileCoverage[] {
  return Object.entries(data).flatMap(([name, value]) => {
    if (name === "total" || !isObj(value)) return [];
    return [
      {
        path: resolve(name),
        lines: new Map(),
        line: stats(value["lines"]),
        branch: stats(value["branches"]),
        fn: stats(value["functions"]),
      },
    ];
  });
}

/** Istanbul `coverage-final.json`: a statement's line is where it starts; the highest count wins. */
function final(data: Obj, resolve: (name: string) => string): FileCoverage[] {
  const files = new Files(resolve);
  for (const [name, value] of Object.entries(data)) {
    if (!isObj(value) || !isObj(value["statementMap"]) || !isObj(value["s"])) continue;
    const acc = files.at(typeof value["path"] === "string" ? value["path"] : name);
    for (const [id, where] of Object.entries(value["statementMap"])) {
      const start = isObj(where) && isObj(where["start"]) ? num(where["start"]["line"]) : 0;
      if (start > 0) acc.peak(start, num((value["s"] as Obj)[id]));
    }
    for (const counts of Object.values(isObj(value["b"]) ? value["b"] : {}))
      for (const count of Array.isArray(counts) ? counts : []) {
        acc.branch.total++;
        if (num(count) > 0) acc.branch.covered++;
      }
    for (const count of Object.values(isObj(value["f"]) ? value["f"] : {})) {
      acc.fn.total++;
      if (num(count) > 0) acc.fn.covered++;
    }
  }
  return files.done();
}

/** coverage.py `coverage json`: executed and missing line numbers per file. */
function coveragepy(files: Obj, resolve: (name: string) => string): FileCoverage[] {
  const out = new Files(resolve);
  for (const [name, value] of Object.entries(files)) {
    if (!isObj(value)) continue;
    const acc = out.at(name);
    for (const line of Array.isArray(value["executed_lines"]) ? value["executed_lines"] : [])
      acc.peak(num(line), 1);
    for (const line of Array.isArray(value["missing_lines"]) ? value["missing_lines"] : [])
      acc.peak(num(line), 0);
    const s = isObj(value["summary"]) ? value["summary"] : {};
    acc.branch.total += num(s["num_branches"]);
    acc.branch.covered += num(s["covered_branches"]);
  }
  return out.done();
}

/** Which JSON report this is; undefined when none of the known shapes. */
export function parseJson(
  data: unknown,
  resolve: (name: string) => string,
): { format: Format; files: FileCoverage[] } | undefined {
  if (!isObj(data)) return undefined;
  if (isObj(data["files"]) && isObj(data["meta"]))
    return { format: "coveragepy", files: coveragepy(data["files"], resolve) };
  if (isObj(data["total"]) && isObj(data["total"]["lines"]))
    return { format: "istanbul-summary", files: summary(data, resolve) };
  if (Object.values(data).some((v) => isObj(v) && isObj(v["statementMap"])))
    return { format: "istanbul", files: final(data, resolve) };
  return undefined;
}
