import { describe, expect, it } from "vitest";
import { parse } from "../src/parse.ts";
import * as f from "./fixtures.ts";

const near = (value: number | undefined, expected: number) =>
  expect(value ?? 0).toBeCloseTo(expected, 6);

describe("parse", () => {
  it("reads go test -bench and drops the processor count from the name", () => {
    const out = parse(f.GO);
    expect(out.map((r) => r.name)).toEqual(["BenchmarkSum", "BenchmarkSub/small"]);
    near(out[0]?.meanNs, 33.93);
    near(out[1]?.meanNs, 0.3247);
  });

  it("reads the built-in cargo harness with its spread", () => {
    expect(parse(f.LIBTEST)).toEqual([
      { name: "tests::fast", meanNs: 812, stddevNs: 31 },
      { name: "tests::slow", meanNs: 1204551, stddevNs: 88420 },
    ]);
  });

  it("reads criterion, the name on the line before when it is long", () => {
    const out = parse(f.CRITERION);
    expect(out.map((r) => r.name)).toEqual(["fib 20", "a_rather_long_benchmark_name_for_sorting"]);
    near(out[0]?.meanNs, 26251);
    near(out[1]?.meanNs, 3200100);
  });

  it("reads benchmark.js as time per operation", () => {
    const out = parse(f.BENCHMARK_JS);
    expect(out.map((r) => r.name)).toEqual(["array#forEach", "array#for"]);
    near(out[0]?.meanNs, 1e9 / 1234567);
  });

  it("reads vitest bench, whose mean is in milliseconds", () => {
    const out = parse(f.VITEST);
    expect(out.map((r) => r.name)).toEqual(["native sort", "custom sort"]);
    near(out[0]?.meanNs, 810000);
    near(out[1]?.meanNs, 8100000);
  });

  it("reads the tinybench table", () => {
    expect(parse(f.TINYBENCH)).toEqual([
      { name: "parse", meanNs: 810.5 },
      { name: "render", meanNs: 2500 },
    ]);
  });

  it("reads the pytest-benchmark table in its own time unit, with the standard deviation", () => {
    expect(parse(f.PYTEST)).toEqual([
      { name: "test_fast[1-2]", meanNs: 11000, stddevNs: 1500 },
      { name: "test_slow", meanNs: 1250000, stddevNs: 150000 },
    ]);
  });

  it("reads hyperfine, the name from the Benchmark line", () => {
    expect(parse(f.HYPERFINE)).toEqual([
      { name: "true", meanNs: 3e6, stddevNs: 1e6 },
      { name: "sleep 0.01", meanNs: 17.2e6, stddevNs: 3.4e6 },
    ]);
  });

  it("reads lines of JSON from a command of your own, in any time unit", () => {
    expect(parse(f.JSON_LINES)).toEqual([
      { name: "parse", meanNs: 1.5e6, stddevNs: 1e5 },
      { name: "render", meanNs: 820000 },
    ]);
  });

  it("numbers a name that repeats and finds nothing in other text", () => {
    const twice = `{"name":"a","mean":1,"unit":"ms"}\n{"name":"a","mean":2,"unit":"ms"}\n`;
    expect(parse(twice).map((r) => r.name)).toEqual(["a", "a #2"]);
    expect(parse("all good\n3 tests passed\n")).toEqual([]);
    expect(
      parse(`{"name":"a","mean":0,"unit":"ms"}\n{"name":"b","mean":1,"unit":"parsecs"}`),
    ).toEqual([]);
  });
});
