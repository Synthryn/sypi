import { afterEach, describe, expect, it } from "vitest";
import type { OriginalRead } from "../../../../../apps/sypi/src/runtime/originals.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { FakeOriginals, mountOriginals, unmountOriginals } from "./harness.tsx";

afterEach(unmountOriginals);

const EDIT = {
  operation: {
    kind: "managed-file-edit",
    path: "greet.ts",
    journalSubmissionId: "request-a",
    grantId: "grant-77",
    runId: "run-1",
  },
  result: {
    status: "completed",
    operation: "edit",
    revision: "sha256:abc",
    diff: "--- greet.ts\n+++ greet.ts\n@@ -1,1 +1,2 @@\n-old line\n+new line\n+second line",
    files: ["greet.ts"],
    added: 2,
    removed: 1,
  },
};

const COMMAND = {
  operation: {
    kind: "direct-command",
    callId: "call-9",
    grantId: "grant-5",
    action: { executable: "/bin/echo", argv: ["hello", "world"], cwd: "/work" },
  },
  result: {
    status: "completed",
    operation: "command",
    exitCode: 3,
    stdout: "printed out\n",
    stderr: "oops\n",
  },
};

const stored = (value: unknown): OriginalRead => {
  const text = JSON.stringify(value);
  return {
    status: "available",
    text,
    truncated: false,
    totalBytes: text.length,
    capture: undefined,
    pinned: false,
  };
};

async function open(value: unknown, columns = 120) {
  const originals = new FakeOriginals();
  originals.onRead = () => Promise.resolve(stored(value));
  const m = await mountOriginals(originals, { columns });
  await m.open();
  return { m, originals };
}

describe("a stored original drawn as a page", () => {
  it("shows an edit as a header, labelled request rows and a diff, not one JSON string", async () => {
    const { m } = await open(EDIT);
    const frame = m.frame();
    expect(frame).toContain("greet.ts");
    expect(frame).toContain("completed");
    expect(frame).toContain("Retention: 7 days");
    expect(frame).toContain("Pin original");
    expect(frame).toContain("Request");
    expect(frame).toContain("Path");
    expect(frame).toContain("new line");
    expect(frame).toContain("second line");
    expect(frame).not.toContain("\\n");
    expect(frame).not.toContain('"operation"');
    // The runtime's ids stay out of the way.
    expect(frame).not.toContain("grant-77");
    expect(frame).toContain("Show details");
  });

  it("keeps ids behind Details and brings them back on a click and on its key", async () => {
    const { m } = await open(EDIT);
    await m.view.user.press(m.view.getByRole("button", { name: "Show details" }));
    await m.settle();
    expect(m.frame()).toContain("grant-77");
    expect(m.frame()).toContain("Hide details");
    await m.keys("i");
    expect(m.frame()).not.toContain("grant-77");
  });

  it("shows a command as the command card: line, exit chip, both streams", async () => {
    const { m } = await open(COMMAND);
    const frame = m.frame();
    expect(frame).toContain("$ /bin/echo hello world");
    expect(frame).toContain("exit 3");
    expect(frame).toContain("printed out");
    expect(frame).toContain("oops");
    expect(frame).toContain("Action · cwd");
    expect(frame).not.toContain("call-9");
  });

  it("draws any other JSON result as structured rows", async () => {
    const { m } = await open({
      operation: { kind: "plugin-call", tool: "lookup" },
      result: { status: "completed", hits: 4, label: "found it" },
    });
    expect(m.frame()).toContain("found it");
    expect(m.frame()).not.toContain('"hits"');
  });

  it("switches to the raw JSON and back", async () => {
    const { m } = await open(EDIT);
    await m.view.user.press(m.view.getByRole("button", { name: "Raw" }));
    await m.settle();
    expect(m.frame()).toContain('"operation"');
    expect(m.frame()).toContain("Formatted");
    expect(m.frame()).not.toContain("Request");
    await m.keys("r");
    expect(m.frame()).toContain("Request");
    expect(m.frame()).toContain("Raw");
  });

  it("pins from the header and shows the pinned chip", async () => {
    const { m, originals } = await open(EDIT);
    await m.view.user.press(m.view.getByRole("button", { name: "Pin original" }));
    await m.settle();
    expect(originals.pins).toEqual([true]);
    expect(m.frame()).toContain("Pinned");
    expect(m.frame()).toContain("Unpin original");
  });

  it("flags a partial capture", async () => {
    const originals = new FakeOriginals();
    originals.onRead = () =>
      Promise.resolve({
        ...stored(COMMAND),
        capture: { partial: true, limitBytes: undefined },
      });
    const m = await mountOriginals(originals);
    await m.open();
    expect(m.frame()).toContain("Partial capture");
  });

  it("follows the user's words and cuts long request values at their limit", async () => {
    const long = { ...EDIT, operation: { ...EDIT.operation, note: "x".repeat(300) } };
    const { m } = await open(long);
    m.config.set(testConfig({ originals: { valueChars: 30 } }));
    await m.settle();
    expect(m.frame()).toContain("x".repeat(30));
    expect(m.frame()).not.toContain("x".repeat(40));
    await m.keys("r");
    expect(m.frame()).toContain("x".repeat(100));
  });

  it("scrolls a tall page with the arrow keys", async () => {
    const diff = ["@@ -1,1 +1,60 @@", ...Array.from({ length: 60 }, (_, at) => `+row ${at + 1}`)];
    const { m } = await open({
      ...EDIT,
      result: { ...EDIT.result, diff: diff.join("\n"), added: 60 },
    });
    expect(m.frame()).not.toContain("row 60");
    for (let page = 0; page < 6; page++) await m.keys("{PageDown}");
    expect(m.frame()).toContain("row 60");
  });
});
