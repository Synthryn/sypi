import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isToolSchema,
  matchesToolSchema,
  type ToolSchema,
} from "../../../packages/protocol/src/plugin-customization-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { declarations } from "../src/declarations.ts";
import { WRITES } from "../src/writes.ts";
import { issueObject, pullRequest } from "./fixtures.ts";
import { createHarness, type Harness } from "./harness.ts";
import { CHECKOUT, forgeRoutes, API } from "./routes.ts";
import { json } from "./server.ts";

interface Tool {
  contributionId: string;
  inputSchema: ToolSchema;
  outputSchema: ToolSchema;
  consent: { readOnly?: boolean };
}
const tools = manifest.tools as unknown as Tool[];

/** A valid call of every read tool, against the shared routes. */
const READS: Record<string, unknown> = {
  "forgejo.repo.view": {},
  "forgejo.pr.list": { state: "open", limit: 8 },
  "forgejo.pr.view": { number: 7 },
  "forgejo.pr.files": { number: 7, limit: 5 },
  "forgejo.pr.diff": { number: 7 },
  "forgejo.pr.comments": { number: 7 },
  "forgejo.commit.status": {},
  "forgejo.issue.list": { state: "open", limit: 8 },
  "forgejo.issue.view": { number: 9 },
  "forgejo.run.list": { limit: 8 },
  "forgejo.run.view": { runId: 9 },
  "forgejo.run.logs": { jobId: 502, tail: true },
};
const WRITE_CALLS: Record<string, unknown> = {
  "forgejo.pr.create": { title: "Add cache", base: "main", head: "feature/cache" },
  "forgejo.pr.comment": { number: 7, body: "Rebased" },
  "forgejo.pr.merge": { number: 7, method: "squash", deleteBranch: true },
  "forgejo.issue.create": { title: "Crash", body: "Steps", labels: ["bug"] },
  "forgejo.issue.comment": { number: 9, body: "Fixed" },
  "forgejo.run.rerun": { runId: 9 },
};

const all: Harness[] = [];
afterEach(async () => {
  await Promise.all(all.splice(0).map((h) => h.cleanup()));
});
const harness = async () => {
  const h = await createHarness({ routes: forgeRoutes(), git: CHECKOUT });
  all.push(h);
  h.server.routes[`POST ${API}/pulls`] = json({ number: 13 }, 201);
  h.server.routes[`GET ${API}/pulls/13`] = json(pullRequest(13));
  h.server.routes[`GET ${API}/issues/12`] = json(issueObject(12));
  return h;
};
const byId = (a: string, b: string) => a.localeCompare(b);

describe("the manifest", () => {
  it("is made of schemas the host accepts", () => {
    for (const tool of tools) {
      expect(isToolSchema(tool.inputSchema), `${tool.contributionId} input`).toBe(true);
      expect(isToolSchema(tool.outputSchema), `${tool.contributionId} output`).toBe(true);
    }
  });

  it("declares exactly the tools the package implements, titled, reads read-only", () => {
    const ids = tools.map((tool) => tool.contributionId);
    expect(ids.toSorted(byId)).toEqual([...Object.keys(READS), ...WRITES].toSorted(byId));
    expect(Object.keys(manifest.toolTitles).toSorted(byId)).toEqual(ids.toSorted(byId));
    for (const tool of tools)
      expect(tool.consent.readOnly === true, tool.contributionId).toBe(
        !WRITES.includes(tool.contributionId),
      );
  });

  it("offers the guided API setup, the /forge command, a link menu and the settle observer", () => {
    expect(manifest.guidedSetup).toBe("git-host-api-directory");
    expect(manifest.commands.map((command) => command.name)).toEqual(["forge"]);
    expect(manifest.menus).toEqual([
      { id: "forge-link", target: "link", label: "Show in Forgejo panel", command: "forge" },
    ]);
    expect(manifest.hooks).toEqual([{ event: "run.settled", activation: "on-demand" }]);
    expect(manifest.ui.surfaces).toEqual(["session-panel", "running-work"]);
    const kinds = declarations.map((entry) => entry.kind);
    expect(kinds.filter((kind) => kind === "tool")).toHaveLength(tools.length);
    expect(kinds).toEqual(expect.arrayContaining(["command", "observer", "view"]));
  });
});

describe("tool results fit the declared schemas", () => {
  for (const [id, input] of Object.entries(READS)) {
    it(`${id}: the call and its result`, async () => {
      const tool = tools.find((entry) => entry.contributionId === id) as Tool;
      expect(matchesToolSchema(tool.inputSchema, input)).toBe(true);
      const out = await (await harness()).invoke(id, input);
      expect(matchesToolSchema(tool.outputSchema, out), JSON.stringify(out).slice(0, 400)).toBe(
        true,
      );
    });
  }

  for (const [id, input] of Object.entries(WRITE_CALLS)) {
    it(`${id}: the call and its result, with the settled outcome`, async () => {
      const tool = tools.find((entry) => entry.contributionId === id) as Tool;
      expect(matchesToolSchema(tool.inputSchema, input)).toBe(true);
      const h = await harness();
      const call = h.invoke(id, input);
      await vi.waitFor(() => expect(h.buttons()).toContain("approve-w1"));
      await h.press("approve-w1");
      const out = await call;
      expect(matchesToolSchema(tool.outputSchema, out), JSON.stringify(out).slice(0, 400)).toBe(
        true,
      );
      expect(out).toMatchObject({ status: "posted" });
    });
  }

  it("a very long log still fits: the text cap holds", async () => {
    const h = await harness();
    h.server.routes[`GET ${API}/actions/jobs/502/logs?format=text`] = {
      status: 200,
      body: `${"x".repeat(80)}\n`.repeat(900),
    };
    const out = (await h.invoke("forgejo.run.logs", { jobId: 502 })) as {
      text: string;
      truncated: boolean;
    };
    const tool = tools.find((entry) => entry.contributionId === "forgejo.run.logs") as Tool;
    expect(out.truncated).toBe(true);
    expect(matchesToolSchema(tool.outputSchema, out)).toBe(true);
  });
});
