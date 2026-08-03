import { describe, expect, it } from "vitest";
import {
  createReviewWorkspaceState,
  filterReviewBranches,
  orderReviewBranches,
  projectReviewWorkspace,
  updateReviewSelector,
} from "../src/core/review-workspace.ts";

const branches = [
  { ref: "feature/fix", current: true },
  { ref: "main", default: true },
  { ref: "release" },
  { ref: "feature/fix" },
] as const;
const overview = {
  files: [
    { path: "src/a.ts", additions: 4, deletions: 1 },
    { path: "src/b.ts", additions: 2, deletions: 0 },
  ],
  capped: true,
} as const;

describe("review workspace model", () => {
  it("orders current/default facts deterministically and filters each selector independently", () => {
    expect(orderReviewBranches(branches).map((branch) => branch.ref)).toEqual([
      "main",
      "feature/fix",
      "release",
    ]);
    expect(filterReviewBranches(branches, "ff").map((branch) => branch.ref)).toEqual([
      "feature/fix",
    ]);
    const initial = createReviewWorkspaceState(branches);
    const changed = updateReviewSelector(initial, "source", { query: "release" });
    expect(changed.destination).toEqual(initial.destination);
    expect(changed.source.query).toBe("release");
  });

  it("keeps destination/source direction visible in a three-dot ready projection", () => {
    const state = createReviewWorkspaceState(branches);
    const projected = projectReviewWorkspace(branches, state, overview, {
      trustedProject: true,
      integrationAvailable: true,
    });
    expect(projected.comparison).toBe("main...feature/fix");
    expect(projected.validation).toEqual({
      kind: "ready",
      destination: "main",
      source: "feature/fix",
    });
    expect(projected.overview).toMatchObject({
      filesChanged: 2,
      additions: 6,
      deletions: 1,
      capped: true,
    });
    expect(projected.ticket).toEqual({ available: true, message: "optional ticket key" });
  });

  it("rejects reversed unknown source, preserves no-diff comparison, and gates ticket input by trust", () => {
    let state = createReviewWorkspaceState(branches);
    state = updateReviewSelector(state, "source", { selected: "missing" });
    expect(projectReviewWorkspace(branches, state, overview).validation).toEqual({
      kind: "unknown-source",
      ref: "missing",
    });
    state = updateReviewSelector(state, "source", { selected: "main" });
    const sameRef = projectReviewWorkspace(branches, state, overview);
    expect(sameRef.comparison).toBe("main...main");
    expect(sameRef.ticket).toEqual({
      available: false,
      message: "ticket field unavailable: trust this project to use its integration",
    });
    const withTicket = { ...state, ticket: "PROJ-123" };
    expect(projectReviewWorkspace(branches, withTicket, overview).validation).toEqual({
      kind: "ticket-unavailable",
      reason: "ticket field unavailable: trust this project to use its integration",
    });
  });
});
