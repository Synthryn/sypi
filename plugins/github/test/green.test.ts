import { describe, expect, it } from "vitest";
import { combinedStatus } from "./fixtures.ts";
import { BRANCH, json, routes } from "./routes.ts";
import { harness } from "./use.ts";

const withChecks = (runs: { conclusion: string | null; status: string }[]) => {
  const key = Object.keys(routes).find((k) => k.includes("/check-runs")) ?? "";
  const status = Object.keys(routes).find((k) => k.endsWith("/status")) ?? "";
  return {
    ...routes,
    [key]: json({
      total_count: runs.length,
      check_runs: runs.map((run, id) => ({ id, name: `job${id}`, html_url: "", ...run })),
    }),
    [status]: json({
      ...combinedStatus,
      statuses: [],
    }),
  };
};
const insert = (h: ReturnType<typeof harness>) =>
  h.panelIds().find((id) => id.startsWith("client:insert:"));

describe("/green", () => {
  it("stops, offering no fix, once every check passes", async () => {
    const h = harness({
      git: BRANCH,
      routes: withChecks([{ status: "completed", conclusion: "success" }]),
    });
    const result = (await h.command("green")) as { status: string };
    expect(result.status).toContain("CI is green");
    expect(insert(h)).toBeUndefined();
  });

  it("waits while checks run, without calling the agent", async () => {
    const h = harness({
      git: BRANCH,
      routes: withChecks([{ status: "in_progress", conclusion: null }]),
    });
    const result = (await h.command("green")) as { status: string };
    expect(result.status).toContain("Run /green again");
    expect(insert(h)).toBeUndefined();
  });

  it("on failure hands the agent a fix-and-recheck instruction naming the failing check", async () => {
    const h = harness({ git: BRANCH });
    const result = (await h.command("green")) as { status: string };
    expect(result.status).toContain("failure");
    const prompt = insert(h);
    expect(prompt).toContain("Make CI green on PR #7");
    expect(prompt).toContain("lint");
    expect(prompt).not.toContain("build");
    expect(prompt).toContain("github.pr.checks");
    expect(prompt?.length).toBeLessThanOrEqual(240);
  });
});
