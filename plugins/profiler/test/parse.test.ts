import { describe, expect, it } from "vitest";
import { functions, percent } from "../src/model.ts";
import { parseProfile } from "../src/parse.ts";
import {
  COLLAPSED,
  CPU_PROFILE,
  HEAP_PROFILE,
  PERF_SCRIPT,
  pprofFile,
  SAMPLE_REPORT,
} from "./fixtures.ts";

const parse = (
  input: unknown,
  options = { idle: false, sampleUs: undefined as number | undefined },
) =>
  parseProfile(
    typeof input === "string" || input instanceof Uint8Array
      ? Buffer.from(input)
      : Buffer.from(JSON.stringify(input)),
    options,
  );
const row = (input: ReturnType<typeof parse>, name: string) =>
  functions(input).find((entry) => entry.name === name);

describe("V8 CPU profile", () => {
  it("counts the time each sample stood for as self time in microseconds", () => {
    const profile = parse(CPU_PROFILE);
    expect(profile.unit).toBe("us");
    expect(row(profile, "hot")).toMatchObject({
      self: 4000,
      total: 4000,
      where: "/app/main.js:20",
    });
    expect(row(profile, "cold")?.self).toBe(1000);
    expect(row(profile, "main")).toMatchObject({ self: 1000, total: 6000 });
  });

  it("leaves idle time out of the total unless asked", () => {
    expect(parse(CPU_PROFILE).total).toBe(6000);
    const withIdle = parse(CPU_PROFILE, { idle: true, sampleUs: undefined });
    expect(withIdle.total).toBe(8000);
    expect(row(withIdle, "(idle)")?.self).toBe(2000);
  });

  it("refuses a profile without samples", () => {
    expect(() => parse({ ...CPU_PROFILE, samples: [], timeDeltas: [] })).toThrow("no samples");
  });
});

describe("V8 heap profile", () => {
  it("reports the bytes held per allocation site", () => {
    const profile = parse(HEAP_PROFILE);
    expect(profile.unit).toBe("bytes");
    expect(profile.total).toBe(3500);
    expect(row(profile, "parse")?.self).toBe(3000);
  });
});

describe("collapsed stacks", () => {
  it("builds the tree from root-first stacks, with places split off", () => {
    const profile = parse(COLLAPSED);
    expect(profile.unit).toBe("samples");
    expect(row(profile, "work")).toMatchObject({ self: 30, total: 30, where: "app.py:9" });
    expect(row(profile, "run")?.total).toBe(40);
    expect(row(profile, "<module>")?.total).toBe(50);
  });

  it("turns samples into microseconds when the rate is known", () => {
    const profile = parse(COLLAPSED, { idle: false, sampleUs: 10000 });
    expect(profile.unit).toBe("us");
    expect(row(profile, "work")?.self).toBe(300000);
  });
});

describe("perf script", () => {
  it("folds each sample's leaf-first frames and drops symbol offsets", () => {
    const profile = parse(PERF_SCRIPT, { idle: false, sampleUs: 1000 });
    expect(row(profile, "work")).toMatchObject({ self: 2000, where: "/usr/bin/app" });
    expect(row(profile, "main")?.total).toBe(3000);
    expect(row(profile, "setup")?.self).toBe(1000);
  });
});

describe("macOS sample report", () => {
  it("derives self time from the totals of a frame and its children", () => {
    const profile = parse(SAMPLE_REPORT);
    expect(profile.unit).toBe("us");
    expect(row(profile, "main")).toMatchObject({ total: 100000, self: 10000 });
    expect(row(profile, "compute")).toMatchObject({ total: 70000, self: 0, where: "app" });
    expect(row(profile, "inner(int)")?.self).toBe(70000);
    expect(row(profile, "io")?.where).toBe("libsystem_kernel.dylib");
  });

  it("leaves out threads parked in a wait call unless idle time is kept", () => {
    expect(parse(SAMPLE_REPORT).total).toBe(100000);
    expect(row(parse(SAMPLE_REPORT), "__psynch_cvwait")).toBeUndefined();
    const kept = parse(SAMPLE_REPORT, { idle: true, sampleUs: undefined });
    expect(kept.total).toBe(150000);
    expect(row(kept, "__psynch_cvwait")?.self).toBe(50000);
  });
});

describe("Go pprof", () => {
  it("reads a gzipped profile: nanoseconds become microseconds and inlined calls nest", () => {
    const profile = parse(pprofFile());
    expect(profile.unit).toBe("us");
    expect(profile.total).toBe(6000);
    expect(row(profile, "main.helper")).toMatchObject({ self: 6000, where: "main.go:19" });
    expect(row(profile, "main.run")).toMatchObject({ self: 0, total: 6000 });
  });
});

describe("unreadable files", () => {
  it("names what is wrong instead of returning an empty table", () => {
    expect(() => parse("")).toThrow("empty");
    expect(() => parse("{not json")).toThrow("not valid JSON");
    expect(() => parse({ hello: 1 })).toThrow("neither");
    expect(() => parse("just words")).toThrow("No collapsed stacks");
  });
});

describe("percent", () => {
  it("gives one decimal from whole numbers", () => {
    expect(percent(1, 3)).toBe("33.3%");
    expect(percent(5, 5)).toBe("100.0%");
    expect(percent(0, 0)).toBe("0.0%");
  });
});
