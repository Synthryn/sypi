import { describe, expect, it, vi } from "vitest";
import {
  isToolSchema,
  matchesToolSchema,
  type ToolSchema,
} from "../../../packages/protocol/src/plugin-customization-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { WRITES } from "../src/writes.ts";
import { TOKEN_SETTINGS } from "./harness.ts";
import { BRANCH } from "./routes.ts";
import { harness } from "./use.ts";

interface Tool {
  contributionId: string;
  inputSchema: ToolSchema;
  outputSchema: ToolSchema;
  consent: { readOnly?: boolean };
}
const tools = manifest.tools as unknown as Tool[];

/** A valid call of every read tool, against the shared routes. */
const READS: Record<string, unknown> = {
  "github.repo.view": {},
  "github.pr.list": { state: "open" },
  "github.pr.view": { number: 7 },
  "github.pr.files": { number: 7 },
  "github.pr.diff": { number: 7 },
  "github.pr.checks": { number: 7 },
  "github.pr.comments": { number: 7 },
  "github.issue.list": { state: "open" },
  "github.issue.view": { number: 9 },
  "github.run.list": { limit: 10 },
  "github.run.view": { runId: 9 },
  "github.run.logs": { jobId: 502, filter: "FAIL", tail: true },
  "github.search.code": { query: "Cache" },
  "github.release.list": {},
  "github.release.view": { tag: "v1.0.0" },
  address: { path: "acme/app/pulls/7/diff", query: "" },
  "address-list": { path: "", query: "" },
};
const WRITE_CALLS: Record<string, unknown> = {
  "github.issue.create": { title: "Crash", body: "Steps", labels: ["bug"] },
  "github.issue.comment": { number: 9, body: "Fixed" },
  "github.pr.comment": { number: 7, body: "Rebased" },
  "github.pr.create": { title: "Add cache", base: "main", head: "feature/cache", draft: false },
  "github.pr.update": { number: 7, title: "New title", state: "open" },
  "github.pr.checkout": { number: 7 },
  "github.pr.merge": { number: 7, method: "squash" },
  "github.pr.review": {
    number: 7,
    event: "COMMENT",
    comments: [{ path: "src/cache.ts", line: 12, body: "Expire this." }],
  },
};

describe("the manifest", () => {
  it("is made of schemas the host accepts", () => {
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(isToolSchema(tool.inputSchema), `${tool.contributionId} input`).toBe(true);
      expect(isToolSchema(tool.outputSchema), `${tool.contributionId} output`).toBe(true);
    }
  });

  it("declares exactly the tools the package implements, titled, reads read-only", () => {
    const ids = tools.map((tool) => tool.contributionId);
    expect(ids.toSorted((a, b) => a.localeCompare(b))).toEqual(
      [...Object.keys(READS), ...WRITES].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(Object.keys(manifest.toolTitles).toSorted((a, b) => a.localeCompare(b))).toEqual(
      ids.toSorted((a, b) => a.localeCompare(b)),
    );
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools)
      expect(tool.consent.readOnly === true, tool.contributionId).toBe(
        !WRITES.includes(tool.contributionId),
      );
  });

  it("offers the guided API setup", () => {
    expect(manifest.guidedSetup).toBe("git-host-api");
    expect(manifest.displayName).toBe("GitHub");
  });
});

describe("tool results fit the declared schemas", () => {
  for (const [id, input] of Object.entries(READS)) {
    it(`${id}: the call and its result`, async () => {
      const tool = tools.find((entry) => entry.contributionId === id) as Tool;
      expect(matchesToolSchema(tool.inputSchema, input)).toBe(true);
      const h = harness({ git: BRANCH });
      const out = await h.invoke(id, input);
      expect(matchesToolSchema(tool.outputSchema, out), JSON.stringify(out).slice(0, 400)).toBe(
        true,
      );
    });
  }

  for (const [id, input] of Object.entries(WRITE_CALLS)) {
    it(`${id}: the call and its result, with the settled outcome`, async () => {
      const tool = tools.find((entry) => entry.contributionId === id) as Tool;
      expect(matchesToolSchema(tool.inputSchema, input)).toBe(true);
      const h = harness({
        git: BRANCH,
        settings: id === "github.pr.create" ? undefined : undefined,
      });
      const call = h.invoke(id, input);
      await vi.waitFor(() => expect(h.panelIds()).toContain("approve-w1"));
      await h.press("approve-w1");
      const out = await call;
      expect(matchesToolSchema(tool.outputSchema, out), JSON.stringify(out).slice(0, 400)).toBe(
        true,
      );
      expect(out).toMatchObject({ status: "posted" });
    });
  }

  it("a cut log still fits: the stdout cap holds", async () => {
    const long = "x".repeat(40000);
    const h = harness({
      routes: { "GET /repos/acme/app/actions/jobs/502/logs": { status: 200, body: long } },
    });
    const out = (await h.invoke("github.run.logs", { jobId: 502 })) as {
      stdout: string;
      truncated: boolean;
    };
    const tool = tools.find((entry) => entry.contributionId === "github.run.logs") as Tool;
    expect(out.stdout).toHaveLength(32768);
    expect(out.truncated).toBe(true);
    expect(matchesToolSchema(tool.outputSchema, out)).toBe(true);
  });

  it("logBytes sets how much of a job log is read before it is cut", async () => {
    const log = `${"x".repeat(100000)}THE-END`;
    const routes = { "GET /repos/acme/app/actions/jobs/502/logs": { status: 200, body: log } };
    const whole = (await harness({ routes }).invoke("github.run.logs", { jobId: 502 })) as {
      stdout: string;
      truncated: boolean;
    };
    expect(whole.stdout).toContain("THE-END");
    const cut = (await harness({ routes, settings: { logBytes: 65536 } }).invoke(
      "github.run.logs",
      { jobId: 502 },
    )) as { stdout: string; truncated: boolean };
    expect(cut.stdout).not.toContain("THE-END");
    expect(cut.truncated).toBe(true);
  });

  it("token results fit too", async () => {
    const tool = tools.find((entry) => entry.contributionId === "github.pr.view") as Tool;
    const h = harness({ settings: TOKEN_SETTINGS });
    expect(
      matchesToolSchema(tool.outputSchema, await h.invoke("github.pr.view", { number: 7 })),
    ).toBe(true);
  });
});
