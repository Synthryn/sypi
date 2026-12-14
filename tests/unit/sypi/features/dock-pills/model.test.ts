import { describe, expect, it } from "vitest";
import { pillIds, pillsOf } from "../../../../../apps/sypi/src/features/dock-pills/model.ts";
import type { SegmentData } from "../../../../../apps/sypi/src/features/statusline/segments.ts";

const data = {} as SegmentData;

describe("pillsOf", () => {
  it("drops segments with no text and keeps the order given", () => {
    const pills = pillsOf(
      [
        { id: "jobs", render: () => "2 jobs" },
        { id: "agents", render: () => "" },
        { id: "gone", render: () => null },
        { id: "todos", render: () => ({ text: "1/3 todos", tone: "muted" }) as never },
        { id: "pkg.build", render: () => "build ok" },
      ],
      data,
    );
    expect(pills).toEqual([
      { id: "jobs", text: "2 jobs" },
      { id: "todos", text: "1/3 todos" },
      { id: "pkg.build", text: "build ok" },
    ]);
  });

  it("lists the core segments first and each id once", () => {
    expect(pillIds(["acme.x", "jobs"])).toEqual(["jobs", "agents", "todos", "acme.x"]);
  });
});
