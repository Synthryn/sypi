import { describe, expect, it } from "vitest";
import {
  covers,
  deviationsOf,
  improvement,
  show,
  standing,
  type Run,
  type Session,
  type Verdict,
} from "../src/store.ts";

const run = (n: number, status: Verdict, metric: number | null, extra: Partial<Run> = {}): Run => ({
  n,
  segment: 1,
  status,
  metric,
  description: `run ${n}`,
  metrics: [],
  asi: [],
  commit: "",
  changed: [],
  deviations: [],
  justification: "",
  durationMs: 1,
  at: 0,
  flagged: "",
  ...extra,
});

const session = (runs: Run[], direction: "lower" | "higher" = "lower"): Session => ({
  name: "s",
  goal: "",
  command: "x",
  metric: "m",
  unit: "ms",
  direction,
  scopePaths: [],
  offLimits: [],
  maxRuns: 0,
  branch: "b",
  baselineCommit: "c",
  segment: 1,
  active: true,
  protectedFiles: [],
  notes: "",
  ideas: [],
  runs,
  pending: null,
  serial: runs.length,
});

describe("standing", () => {
  it("takes the first run as baseline and the best kept as best", () => {
    const now = standing(
      session([run(1, "keep", 100), run(2, "discard", 40), run(3, "keep", 90), run(4, "keep", 95)]),
    );
    expect(now).toMatchObject({ baseline: 100, best: 90, runs: 4 });
  });

  it("reads direction: higher is better", () => {
    const now = standing(
      session([run(1, "keep", 10), run(2, "keep", 30), run(3, "keep", 20)], "higher"),
    );
    expect(now.best).toBe(30);
  });

  it("leaves flagged runs out of baseline and best", () => {
    const now = standing(
      session([
        run(1, "keep", 100, { flagged: "wrong" }),
        run(2, "keep", 80),
        run(3, "keep", 1, { flagged: "cheat" }),
      ]),
    );
    expect(now).toMatchObject({ baseline: 80, best: 80, runs: 1 });
  });

  it("scores confidence as improvement over the noise floor, once there is enough data", () => {
    const few = standing(session([run(1, "keep", 100), run(2, "keep", 90)]));
    expect(few.confidence).toBeNull();
    const many = standing(
      session([
        run(1, "keep", 100),
        run(2, "discard", 101),
        run(3, "discard", 99),
        run(4, "keep", 80),
      ]),
    );
    expect(many.confidence).toBeGreaterThan(5);
    const flat = standing(session([run(1, "keep", 100), run(2, "keep", 100), run(3, "keep", 100)]));
    expect(flat.confidence).toBeNull();
  });
});

describe("improvement", () => {
  it("is positive when the metric moved the good way", () => {
    expect(improvement(90, 100, "lower")).toBe(10);
    expect(improvement(90, 100, "higher")).toBe(-10);
    expect(improvement(null, 100, "lower")).toBeNull();
    expect(improvement(5, 0, "lower")).toBeNull();
  });
  it("shows units", () => {
    expect(show(1.23456789, "ms")).toBe("1.23457 ms");
    expect(show(null, "ms")).toBe("-");
    expect(show(3, "")).toBe("3");
  });
});

describe("scope", () => {
  it("matches folders, files and globs", () => {
    expect(covers("src", "src/a.ts")).toBe(true);
    expect(covers("src/", "src/a/b.ts")).toBe(true);
    expect(covers("src", "srcs/a.ts")).toBe(false);
    expect(covers("src/*.ts", "src/a.ts")).toBe(true);
    expect(covers("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(covers("src/**/*.ts", "src/a/b.ts")).toBe(true);
    expect(covers("a.b", "aXb")).toBe(false);
  });

  it("finds files outside the scope and inside off-limits", () => {
    const s = { ...session([]), scopePaths: ["src"], offLimits: ["src/gen"] };
    expect(deviationsOf(s, ["src/a.ts", "src/gen/x.ts", "README.md"])).toEqual([
      "src/gen/x.ts",
      "README.md",
    ]);
    expect(deviationsOf(session([]), ["anything"])).toEqual([]);
  });
});
