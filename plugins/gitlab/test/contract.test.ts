import { describe, expect, it } from "vitest";
import { MR } from "./fixtures.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { createHarness, P, SETTINGS } from "./harness.ts";
import { misfits } from "./schema.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const tool = (id: string) => {
  const found = manifest.tools.find((entry) => entry.contributionId === id);
  if (!found) throw new Error(`no tool ${id}`);
  return found as unknown as { inputSchema: never; outputSchema: never };
};
const start = (routes: Record<string, never> = {}) => createHarness({ settings: SETTINGS, routes });
const mine = { project: "acme/web" };

describe("the host checks a tool's input and output against the manifest's schemas", () => {
  it("every read result fits the output schema, even with the longest texts and the most rows", async () => {
    const long = "x".repeat(5000);
    const many = Array.from({ length: 30 }, (_, at) => ({ ...MR, iid: 100 + at, title: long }));
    const h = start({
      [`GET ${P}/merge_requests`]: { body: many },
      [`GET ${P}/merge_requests/12`]: {
        body: { ...MR, description: long.repeat(5), source_branch: long },
      },
    } as never);
    const schema = tool("gitlab_read").outputSchema;
    for (const input of [
      { kind: "merge_request", ...mine, limit: 30 },
      { kind: "merge_request", ...mine, number: 12 },
      { kind: "issue", ...mine, number: 7 },
      { kind: "issue", ...mine },
      { kind: "pipeline", ...mine, number: 9001 },
      { kind: "pipeline", ...mine },
    ])
      expect(misfits(schema, await h.invoke("gitlab_read", input)), JSON.stringify(input)).toEqual(
        [],
      );
  });

  it("every write outcome fits, whatever happened to the comment", async () => {
    const h = start();
    const schema = tool("gitlab_comment").outputSchema;
    const input = { kind: "merge_request", ...mine, number: 12, body: "x".repeat(7000) };
    for (const press of ["discard", "approve"]) {
      const call = h.invoke("gitlab_comment", input);
      const id = await eventually(() => {
        const found = h.panelIds().find((entry) => entry.startsWith(`${press}-`));
        if (found === undefined) throw new Error(`no ${press} button`);
        return found;
      });
      await h.press(id);
      expect(misfits(schema, await call)).toEqual([]);
    }
    expect(misfits(schema, await h.invoke("gitlab_comment", input, 3010))).toEqual([]);
  });

  it("the inputs the tests send fit the input schemas, and the limits the schema names are the limits kept", () => {
    const read = tool("gitlab_read").inputSchema;
    expect(misfits(read, { kind: "issue" })).toEqual([]);
    expect(
      misfits(read, {
        kind: "merge_request",
        project: "a/b/c",
        number: 12,
        state: "merged",
        limit: 30,
      }),
    ).toEqual([]);
    expect(misfits(read, { kind: "pipeline", status: "failed" })).toEqual([]);
    expect(misfits(read, {})).toHaveLength(1);
    expect(misfits(read, { kind: "branch" })).toHaveLength(1);
    expect(misfits(read, { kind: "issue", project: "single" })).toHaveLength(1);
    expect(misfits(read, { kind: "issue", limit: 31 })).toHaveLength(1);
    expect(misfits(read, { kind: "issue", state: "draft" })).toHaveLength(1);
    const comment = tool("gitlab_comment").inputSchema;
    expect(misfits(comment, { kind: "issue", number: 7, body: "x".repeat(8000) })).toEqual([]);
    expect(misfits(comment, { kind: "issue", number: 7, body: "x".repeat(8001) })).toHaveLength(1);
    expect(misfits(comment, { kind: "issue", number: 7, body: "" })).toHaveLength(1);
    expect(misfits(comment, { kind: "pipeline", number: 7, body: "x" })).toHaveLength(1);
    expect(misfits(comment, { kind: "issue", body: "x" })).toHaveLength(1);
    expect(misfits(comment, { kind: "issue", number: 7, body: "x", extra: 1 })).toHaveLength(1);
  });
});
