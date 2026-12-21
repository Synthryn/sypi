import { describe, expect, it } from "vitest";
import { createSkillUses } from "../../../../../apps/sypi/src/features/skills/uses.ts";

function disk() {
  const files = new Map<string, string>();
  return {
    files,
    storage: (profile: string) => ({
      read: () => files.get(profile),
      write: (text: string) => void files.set(profile, text),
    }),
  };
}

describe("skill uses", () => {
  it("counts per profile and survives a reload", () => {
    const { files, storage } = disk();
    const uses = createSkillUses(storage);
    uses.record("A", ["review", "deploy"]);
    uses.record("A", ["review"]);
    uses.record("B", ["review"]);
    expect(uses.counts("A")).toEqual({ review: 2, deploy: 1 });
    expect(uses.counts("B")).toEqual({ review: 1 });
    expect(createSkillUses(storage).counts("A")).toEqual({ review: 2, deploy: 1 });
    files.set("C", "not json");
    expect(createSkillUses(storage).counts("C")).toEqual({});
  });
});
