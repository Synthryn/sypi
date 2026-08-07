import { describe, expect, it } from "vitest";
import { rankHybrid } from "./src/score.ts";
import type { SearchHit } from "./src/store.ts";

describe("sypi-memory hybrid ranking contract", () => {
  it("orders equal-value recalls by stable id rather than caller order", () => {
    const candidates: SearchHit[] = [
      { id: "zeta", namespace: "project", text: "same fact", createdAt: 1, score: 0.8 },
      { id: "alpha", namespace: "project", text: "same fact", createdAt: 1, score: 0.8 },
    ];

    const ranked = rankHybrid(candidates, "same fact", {
      k: 2,
      now: 1,
      decay: false,
      importanceBonus: 0,
    });

    expect(ranked.map((hit) => hit.id)).toEqual(["alpha", "zeta"]);
  });
});
