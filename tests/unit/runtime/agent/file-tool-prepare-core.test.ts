import { describe, expect, it } from "vitest";
import { prepareFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";

function prepare(name: string, args: Record<string, unknown>) {
  return prepareFileToolBatch(
    [{ itemId: "i", callId: "c", name, arguments: JSON.stringify(args) }],
    new Set(),
    true,
    false,
    true,
  );
}
const command = { executable: "ls", argv: [], cwd: ".", why: "list" };
const invalid = { status: "invalid", reason: "malformed-call" };

describe("command time limit argument", () => {
  it("accepts a positive whole number of seconds for a foreground command", () => {
    expect(prepare("command", { ...command, timeoutSeconds: 45 })).toMatchObject({
      status: "valid",
      calls: [{ kind: "command", timeoutSeconds: 45 }],
    });
    const absent = prepare("command", { ...command, timeoutSeconds: null });
    expect(absent).toMatchObject({ status: "valid" });
    expect(absent.status === "valid" && absent.calls[0]).not.toHaveProperty("timeoutSeconds");
  });

  it("refuses zero, fractions and text", () => {
    for (const timeoutSeconds of [0, -3, 1.5, "30"])
      expect(prepare("command", { ...command, timeoutSeconds })).toEqual(invalid);
  });

  it("leaves a background command's limit out, since jobs have their own deadline", () => {
    const job = prepare("command", { ...command, background: true, timeoutSeconds: 30 });
    expect(job).toMatchObject({ status: "valid", calls: [{ background: true }] });
    expect(job.status === "valid" && job.calls[0]).not.toHaveProperty("timeoutSeconds");
  });
});

describe("glob arguments", () => {
  it("fills defaults and refuses an empty pattern or extra keys", () => {
    expect(prepare("glob", { pattern: "**/*.ts" })).toMatchObject({
      status: "valid",
      calls: [{ kind: "glob", input: { pattern: "**/*.ts", hidden: false } }],
    });
    expect(prepare("glob", { pattern: "" })).toEqual(invalid);
    expect(prepare("glob", { pattern: "*", extra: 1 })).toEqual(invalid);
  });
});

describe("workspace search arguments", () => {
  const base = { query: "x", excludes: [], maxFiles: 10, maxBytes: 1024, maxResults: 5 };
  it("accepts the optional search options and works without them", () => {
    expect(prepare("workspace_search", base)).toMatchObject({ status: "valid" });
    expect(
      prepare("workspace_search", { ...base, regex: true, contextBefore: 2, offset: 5 }),
    ).toMatchObject({
      status: "valid",
      calls: [{ input: { regex: true, before: 2, skip: 5 } }],
    });
    expect(prepare("workspace_search", { ...base, contextBefore: 99 })).toEqual(invalid);
  });
});
