import { describe, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { PR } from "./fixtures.ts";
import { createHarness, P, SETTINGS } from "./harness.ts";
import { misfits } from "./schema.ts";

const tool = (id: string) => {
  const found = manifest.tools.find((entry) => entry.contributionId === id);
  if (!found) throw new Error(`no tool ${id}`);
  return found as unknown as { inputSchema: never; outputSchema: never };
};
const start = (routes: Record<string, never> = {}) => createHarness({ settings: SETTINGS, routes });
const mine = { repo: "acme/web" };
const PRS = `${P}/pullrequests`;
const page = (values: unknown[]) => ({ values, size: values.length });

describe("the host checks a tool's input and output against the manifest's schemas", () => {
  it("every read result fits the output schema, even with the longest texts and the most rows", async () => {
    const long = "x".repeat(5000);
    const many = Array.from({ length: 30 }, (_, at) => ({ ...PR, id: 100 + at, title: long }));
    const h = start({
      [`GET ${PRS}`]: { body: page(many) },
      [`GET ${PRS}/12`]: {
        body: { ...PR, description: long.repeat(5), source: { branch: { name: long } } },
      },
    } as never);
    const schema = tool("bitbucket_read").outputSchema;
    for (const input of [
      { kind: "repository", workspace: "acme", limit: 30 },
      { kind: "pull_request", ...mine, limit: 30 },
      { kind: "pull_request", ...mine, number: 12 },
      { kind: "pipeline", ...mine, number: 31 },
      { kind: "pipeline", ...mine },
    ])
      expect(
        misfits(schema, await h.invoke("bitbucket_read", input)),
        JSON.stringify(input),
      ).toEqual([]);
  });

  it("every write outcome fits, whatever happened to the change", async () => {
    const h = start();
    const schema = tool("bitbucket_update").outputSchema;
    const input = { action: "comment", ...mine, number: 12, body: "x".repeat(7000) };
    for (const press of ["discard", "send"]) {
      const call = h.invoke("bitbucket_update", input);
      let id: string | undefined;
      for (let tries = 0; tries < 100 && id === undefined; tries++) {
        id = h.panelIds().find((entry) => entry.startsWith(`${press}-`));
        if (id === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await h.press(id ?? "");
      expect(misfits(schema, await call)).toEqual([]);
    }
    expect(misfits(schema, await h.invoke("bitbucket_update", input, 3010))).toEqual([]);
  });

  it("the inputs the tests send fit the input schemas, and the limits the schema names are the limits kept", () => {
    const read = tool("bitbucket_read").inputSchema;
    expect(misfits(read, { kind: "repository" })).toEqual([]);
    expect(
      misfits(read, {
        kind: "pull_request",
        repo: "a/b",
        number: 12,
        state: "merged",
        limit: 30,
        next: "/repositories/a/b/pullrequests?page=2",
      }),
    ).toEqual([]);
    expect(misfits(read, { kind: "pipeline", workspace: "acme" })).toEqual([]);
    expect(misfits(read, {})).toHaveLength(1);
    expect(misfits(read, { kind: "issue" })).toHaveLength(1);
    expect(misfits(read, { kind: "pipeline", repo: "single" })).toHaveLength(1);
    expect(misfits(read, { kind: "pipeline", repo: "a/b/c" })).toHaveLength(1);
    expect(misfits(read, { kind: "pipeline", limit: 31 })).toHaveLength(1);
    expect(misfits(read, { kind: "pull_request", state: "all" })).toHaveLength(1);
    const update = tool("bitbucket_update").inputSchema;
    expect(misfits(update, { action: "approve", number: 7 })).toEqual([]);
    expect(
      misfits(update, {
        action: "merge",
        number: 7,
        strategy: "squash",
        close_source_branch: true,
      }),
    ).toEqual([]);
    expect(misfits(update, { action: "comment", number: 7, body: "x".repeat(8000) })).toEqual([]);
    expect(misfits(update, { action: "comment", number: 7, body: "x".repeat(8001) })).toHaveLength(
      1,
    );
    expect(misfits(update, { action: "comment", number: 7, body: "" })).toHaveLength(1);
    expect(misfits(update, { action: "decline", number: 7 })).toHaveLength(1);
    expect(misfits(update, { action: "approve" })).toHaveLength(1);
    expect(misfits(update, { action: "approve", number: 7, extra: 1 })).toHaveLength(1);
    expect(misfits(update, { action: "merge", number: 7, strategy: "yolo" })).toHaveLength(1);
  });
});
