import { Files, type Acc, type FileCoverage } from "../model.ts";

/** lcov tracefile: `SF:` opens a file, `DA:line,hits` lines, `BRDA` branches, `FNDA` functions. */
export function parseLcov(text: string, resolve: (name: string) => string): FileCoverage[] {
  const files = new Files(resolve);
  let file: Acc | undefined;
  let summary: { fnf?: number; fnh?: number; brf?: number; brh?: number } = {};
  let sawBranch = false;
  const close = () => {
    if (!file) return;
    if (!sawBranch && summary.brf !== undefined) {
      file.branch.total += summary.brf;
      file.branch.covered += summary.brh ?? 0;
    }
    if (summary.fnf !== undefined) {
      file.fn.total += summary.fnf;
      file.fn.covered += summary.fnh ?? 0;
    }
    file = undefined;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const colon = line.indexOf(":");
    const tag = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1);
    if (tag === "SF") {
      close();
      file = files.at(value);
      summary = {};
      sawBranch = false;
    } else if (!file) continue;
    else if (tag === "DA") {
      const [at = "", hits = "0"] = value.split(",");
      if (/^\d+$/u.test(at)) file.hit(Number(at), Math.max(0, Number(hits) || 0));
    } else if (tag === "BRDA") {
      const taken = value.split(",")[3] ?? "-";
      sawBranch = true;
      file.branch.total++;
      if (taken !== "-" && Number(taken) > 0) file.branch.covered++;
    } else if (tag === "BRF") summary.brf = Number(value) || 0;
    else if (tag === "BRH") summary.brh = Number(value) || 0;
    else if (tag === "FNF") summary.fnf = Number(value) || 0;
    else if (tag === "FNH") summary.fnh = Number(value) || 0;
    else if (tag === "end_of_record") close();
  }
  close();
  return files.done();
}
