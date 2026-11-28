/** One benchmark's result: the mean time of an iteration in nanoseconds, and its spread when the runner says. */
export interface Result {
  readonly name: string;
  readonly meanNs: number;
  readonly stddevNs?: number;
}

const NS: Readonly<Record<string, number>> = {
  ps: 0.001,
  ns: 1,
  us: 1e3,
  µs: 1e3,
  μs: 1e3,
  ms: 1e6,
  s: 1e9,
};

/** Nanoseconds in one `unit`, or undefined for a unit that is not a time. */
export const unitNs = (unit: string): number | undefined => NS[unit.toLowerCase()];

const num = (text: string | undefined) => Number((text ?? "").replaceAll(",", ""));

function ns(value: string | undefined, unit: string | undefined): number | undefined {
  const scale = unitNs(unit ?? "");
  const n = num(value);
  return scale === undefined || !Number.isFinite(n) ? undefined : n * scale;
}

const lines = (text: string) => text.split(/\r?\n/u);

function good(name: string, meanNs: number | undefined, stddevNs?: number): Result[] {
  if (name === "" || meanNs === undefined || !(meanNs > 0)) return [];
  return [stddevNs === undefined ? { name, meanNs } : { name, meanNs, stddevNs }];
}

/** Lines of JSON, the format for a command of your own: `{"name":"x","mean":1.5,"unit":"ms","stddev":0.1}`. */
function json(text: string): Result[] {
  return lines(text).flatMap((line) => {
    if (!line.trimStart().startsWith("{")) return [];
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      const { name, mean, unit, stddev } = entry;
      if (typeof name !== "string" || typeof mean !== "number" || typeof unit !== "string")
        return [];
      const scale = unitNs(unit);
      if (scale === undefined) return [];
      return good(name, mean * scale, typeof stddev === "number" ? stddev * scale : undefined);
    } catch {
      return [];
    }
  });
}

/** `BenchmarkSort-8   1000   1234 ns/op` (go test -bench). */
function go(text: string): Result[] {
  return lines(text).flatMap((line) => {
    const hit = /^(Benchmark\S*?)(?:-\d+)?\s+\d+\s+([\d.]+) ns\/op/u.exec(line);
    return hit ? good(hit[1] ?? "", num(hit[2])) : [];
  });
}

/** `test sort ... bench:   1,234 ns/iter (+/- 56)` (cargo's built-in harness). */
function libtest(text: string): Result[] {
  return lines(text).flatMap((line) => {
    const hit = /^test (\S+)\s+\.\.\. bench:\s+([\d,]+)\s+ns\/iter \(\+\/- ([\d,]+)\)/u.exec(line);
    return hit ? good(hit[1] ?? "", num(hit[2]), num(hit[3])) : [];
  });
}

/** `fib 20   time:   [26.0 µs 26.2 µs 26.5 µs]`, the name on the same line or the one before. */
function criterion(text: string): Result[] {
  const out: Result[] = [];
  let before = "";
  for (const line of lines(text)) {
    const hit = /^(.*?)\s*time:\s+\[([\d.]+) (\S+) ([\d.]+) (\S+) ([\d.]+) (\S+)\]/u.exec(line);
    if (hit) {
      const name = (hit[1] ?? "").trim() || before;
      out.push(...good(name, ns(hit[4], hit[5])));
    } else if (line.trim() !== "" && !/^(Benchmarking|Found|\s)/u.test(line)) before = line.trim();
  }
  return out;
}

/** `fib x 1,234,567 ops/sec ±0.52% (92 runs sampled)` (benchmark.js). */
function benchmarkJs(text: string): Result[] {
  return lines(text).flatMap((line) => {
    const hit = /^(.+?) x ([\d,.]+) ops\/sec ±[\d.]+% \(\d+ runs sampled\)/u.exec(line);
    return hit ? good(hit[1] ?? "", 1e9 / num(hit[2])) : [];
  });
}

/** ` · sort   1,234.5   0.70   1.20   0.81   0.85 ...   ±0.50%   617`: milliseconds in the `mean` column (vitest bench). */
function vitest(text: string): Result[] {
  const row =
    /^\s*[·•]\s+(.+?)\s{2,}([\d,.]+)\s+([\d,.]+)\s+([\d,.]+)\s+([\d,.]+)(?:\s+[\d,.]+){4}\s+±[\d.]+%\s+\d+(?:\s+(?:fastest|slowest))?\s*$/u;
  return lines(text).flatMap((line) => {
    const hit = row.exec(line);
    return hit ? good(hit[1] ?? "", num(hit[5]) * 1e6) : [];
  });
}

const cells = (line: string) =>
  line
    .split("│")
    .slice(1, -1)
    .map((cell) => cell.trim().replace(/^'|'$/gu, ""));

/** console.table output of tinybench: a latency column in ns (mean before the `±`), else ops per second. */
function tinybench(text: string): Result[] {
  const rows = lines(text).filter((line) => line.startsWith("│"));
  const header = rows[0] ? cells(rows[0]) : [];
  const name = header.findIndex((cell) => /^(task )?name$/iu.test(cell));
  const latency = header.findIndex(
    (cell) => /\(ns\)/u.test(cell) && /avg|average|mean/iu.test(cell),
  );
  const ops = header.findIndex((cell) => /ops\/s/u.test(cell));
  if (name < 0 || (latency < 0 && ops < 0)) return [];
  return rows.slice(1).flatMap((line) => {
    const row = cells(line);
    const label = row[name] ?? "";
    if (latency >= 0) return good(label, num((row[latency] ?? "").split("±")[0]?.trim()));
    return good(label, 1e9 / num((row[ops] ?? "").split("±")[0]?.trim()));
  });
}

/** The words of a pytest-benchmark line without the parenthesised notes: `(1.0)`, `(time in us)`. */
const strip = (line: string) =>
  line
    .replace(/\([^)]*\)/gu, "")
    .trim()
    .split(/\s+/u);

/** The table of pytest-benchmark: `Name (time in us)  Min  Max  Mean  StdDev ...` and a row per test. */
function pytest(text: string): Result[] {
  const all = lines(text);
  const at = all.findIndex((line) => /^Name \(time in (\w+)\)/u.test(line));
  if (at < 0) return [];
  const unit = /^Name \(time in (\w+)\)/u.exec(all[at] ?? "")?.[1];
  const head = strip(all[at] ?? "");
  const mean = head.indexOf("Mean");
  const sd = head.indexOf("StdDev");
  if (mean < 0) return [];
  const out: Result[] = [];
  for (const line of all.slice(at + 1)) {
    if (/^-{5,}/u.test(line)) continue;
    if (line.trim() === "") break;
    const row = strip(line);
    const spread = sd < 0 ? undefined : ns(row[sd], unit);
    out.push(...good(row[0] ?? "", ns(row[mean], unit), spread));
  }
  return out;
}

/** `Benchmark 1: cmd` followed by `Time (mean ± σ):  101.5 ms ±   0.4 ms` (hyperfine). */
function hyperfine(text: string): Result[] {
  const out: Result[] = [];
  let name = "";
  for (const line of lines(text)) {
    const title = /^Benchmark \d+: (.+)$/u.exec(line);
    if (title) name = (title[1] ?? "").trim();
    const time = /^\s*Time \(mean ± σ\):\s+([\d.]+) (\S+) ±\s+([\d.]+) (\S+)/u.exec(line);
    if (time) out.push(...good(name, ns(time[1], time[2]), ns(time[3], time[4])));
  }
  return out;
}

const PARSERS = [json, go, libtest, criterion, benchmarkJs, vitest, tinybench, pytest, hyperfine];

/** The benchmarks a runner printed: the first format that finds any; names repeated get a `#2`. */
export function parse(text: string): Result[] {
  for (const one of PARSERS) {
    const found = one(text);
    if (found.length === 0) continue;
    const seen = new Map<string, number>();
    return found.map((result) => {
      const times = (seen.get(result.name) ?? 0) + 1;
      seen.set(result.name, times);
      return times === 1 ? result : { ...result, name: `${result.name} #${times}` };
    });
  }
  return [];
}
