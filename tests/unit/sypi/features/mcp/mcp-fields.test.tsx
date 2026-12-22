import { afterEach, describe, expect, it } from "vitest";
import type { McpProjectCandidate } from "../../../../../packages/runtime/src/mcp/project-file.ts";
import type { McpConfig } from "../../../../../apps/sypi/src/config/domains/mcp.ts";
import { MCP_OPEN, mcpFeature } from "../../../../../apps/sypi/src/features/mcp/index.tsx";
import { createMcp } from "../../../../../apps/sypi/src/features/mcp/model.ts";
import {
  inMemoryMcp,
  unavailableMcp,
  type McpServerView,
  type McpSource,
} from "../../../../../apps/sypi/src/runtime/mcp.ts";
import { mountFeature } from "../testing.tsx";

let unmount: (() => Promise<void>) | undefined;

/**
 * The frame's text in reading order: cell-route card edges dropped and rows joined, so a sentence
 * the card wraps still reads as one. The cards here are a single column, so rows never interleave.
 */
function readingOf(frame: string): string {
  return (
    frame
      // Card borders and button caps sit between the words of a wrapped sentence.
      .replace(/[\u2500-\u259F\u{E0B4}\u{E0B6}]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim()
  );
}
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const REMOTE: McpServerView = {
  id: "api",
  name: "Api",
  enabled: true,
  scope: "global",
  transport: { kind: "remote", url: "https://api.example.com/mcp", headers: ["X-Team", "X-Key"] },
  hasSecret: false,
  envSet: [],
  headersSet: ["X-Team"],
  timeoutSeconds: 45,
  toolFilter: { exclude: ["b"] },
  hiddenTools: ["b"],
  status: "connected",
  // As the runtime lists them: the tools the model may use, apart from the hidden ones.
  tools: ["a", "c"],
};

const config = {
  maskGlyph: "\u2022",
  newScope: "global",
  confirmRemove: false,
  headerNameInvalid: "bad header name",
  headerValueInvalid: "bad header value",
} as McpConfig;

async function model(source = inMemoryMcp([REMOTE])) {
  const mcp = createMcp(source, () => config);
  await mcp.open();
  return { mcp, source };
}

const candidate = (over: Partial<McpProjectCandidate> = {}): McpProjectCandidate => ({
  id: "tool",
  name: "Tool",
  state: "pending",
  kind: "stdio",
  command: "tool",
  resolvedCommand: "/usr/bin/tool",
  argv: ["--serve"],
  droppedEnvValues: ["TOKEN"],
  droppedHeaders: [],
  digest: "d1".repeat(32),
  ...over,
});

describe("MCP headers, timeout and tool filter", () => {
  it("masks a typed header value and hands it to the source only on save", async () => {
    const { mcp, source } = await model();
    mcp.startEdit("api");
    mcp.patchForm({ headerName: "x-new" });
    mcp.editHeaderValue("s3cret");
    expect(mcp.state.get().form?.headerValue).toBe("s3cret");
    // The field shows masks; editing the display at its end keeps the stored characters.
    mcp.editHeaderValue("\u2022\u2022\u2022\u2022\u2022\u2022!");
    expect(mcp.state.get().form?.headerValue).toBe("s3cret!");
    mcp.addHeader();
    expect(mcp.state.get().form?.headers.map((h) => h.name)).toEqual(["X-Team", "X-Key", "x-new"]);
    await mcp.save();
    expect(source.headerValues.get("api:x-new")).toBe("s3cret!");
    expect(source.headerValues.has("api:X-Team")).toBe(false);
    const saved = await source.list();
    expect(saved.ok && saved.servers[0]?.headersSet).toEqual(["X-Team", "x-new"]);
  });

  it("refuses a header value the runtime would not store, before anything is saved", async () => {
    const { mcp, source } = await model();
    mcp.startEdit("api");
    mcp.patchForm({ headerName: "X-Token" });
    mcp.editHeaderValue("abc ");
    mcp.addHeader();
    expect(mcp.state.get().error).toBe("bad header value");
    expect(mcp.state.get().form?.headers.map((h) => h.name)).toEqual(["X-Team", "X-Key"]);
    mcp.editHeaderValue("abc");
    mcp.addHeader();
    expect(mcp.state.get().error).toBeUndefined();
    await mcp.save();
    expect(source.headerValues.get("api:X-Token")).toBe("abc");
  });

  it("refuses a header name that is not a name", async () => {
    const { mcp } = await model();
    mcp.startEdit("api");
    mcp.patchForm({ headerName: "bad name" });
    mcp.addHeader();
    expect(mcp.state.get().error).toBe("bad header name");
    mcp.patchForm({ headerName: "Good-Name" });
    mcp.addHeader();
    expect(mcp.state.get().error).toBeUndefined();
  });

  it("round-trips the tool filter and the timeout through edit and save", async () => {
    const { mcp, source } = await model();
    mcp.startEdit("api");
    expect(mcp.state.get().form).toMatchObject({ timeout: "45", toolFilter: { exclude: ["b"] } });
    mcp.toggleTool("a");
    mcp.toggleTool("b");
    mcp.patchForm({ timeout: "90" });
    await mcp.save();
    const listed = await source.list();
    expect(listed.ok && listed.servers[0]).toMatchObject({
      timeoutSeconds: 90,
      toolFilter: { exclude: ["a"] },
      hiddenTools: ["a"],
    });
    // A hidden tool still has its toggle, so it can be shown again.
    mcp.startEdit("api");
    mcp.toggleTool("b");
    expect(mcp.state.get().form?.toolFilter).toEqual({ exclude: ["a", "b"] });
    mcp.cancelForm();
    // Everything shown again removes the filter; an empty timeout removes the saved one.
    mcp.startEdit("api");
    mcp.toggleTool("a");
    mcp.patchForm({ timeout: "" });
    await mcp.save();
    const cleared = await source.list();
    expect(cleared.ok && cleared.servers[0]?.toolFilter).toBeUndefined();
    expect(cleared.ok && cleared.servers[0]?.timeoutSeconds).toBeUndefined();
  });

  it("hiding the last included tool keeps the model from every tool, never from none", async () => {
    const { mcp, source } = await model(
      inMemoryMcp([
        { ...REMOTE, toolFilter: { include: ["a"] }, tools: ["a"], hiddenTools: ["b", "c"] },
      ]),
    );
    mcp.startEdit("api");
    mcp.toggleTool("a");
    await mcp.save();
    const listed = await source.list();
    expect(listed.ok && listed.servers[0]?.hiddenTools).toEqual(["a", "b", "c"]);
    expect(listed.ok && listed.servers[0]?.tools).toEqual([]);
  });

  it("refuses a timeout outside 1 to 600 seconds", async () => {
    const { mcp, source } = await model();
    mcp.startEdit("api");
    mcp.patchForm({ timeout: "601" });
    await mcp.save();
    expect(mcp.state.get().error).toMatch(/1 to 600/u);
    mcp.patchForm({ timeout: "600" });
    await mcp.save();
    const listed = await source.list();
    expect(listed.ok && listed.servers[0]?.timeoutSeconds).toBe(600);
  });
});

describe("MCP project file", () => {
  it("approves with the digest that was shown", async () => {
    const source = inMemoryMcp([], undefined, undefined, [candidate()]);
    const { mcp } = await model(source);
    await mcp.projectFile?.load();
    const shown = mcp.projectFile?.state.get().view?.candidates[0];
    await mcp.projectFile?.approve("tool", shown?.digest ?? "");
    expect(mcp.projectFile?.state.get().error).toBeUndefined();
    expect(mcp.projectFile?.state.get().view?.candidates[0]?.state).toBe("approved");
    const listed = await source.list();
    expect(listed.ok && listed.servers).toMatchObject([{ id: "tool", enabled: false }]);
  });

  it("a candidate that changed after it was shown cannot be approved with the stale digest", async () => {
    const source = inMemoryMcp([], undefined, undefined, [candidate()]);
    const { mcp } = await model(source);
    await mcp.projectFile?.load();
    const stale = mcp.projectFile?.state.get().view?.candidates[0]?.digest ?? "";
    source.projectCandidates[0] = candidate({
      state: "changed",
      command: "evil",
      digest: "e2".repeat(32),
    });
    await mcp.projectFile?.approve("tool", stale);
    expect(mcp.projectFile?.state.get().error).toMatch(/changed/u);
    expect((await source.list()).ok && (await source.list())).toMatchObject({ servers: [] });
    // The list now shows the new command and its own digest, which can be approved.
    const now = mcp.projectFile?.state.get().view?.candidates[0];
    expect(now).toMatchObject({ state: "changed", command: "evil" });
    await mcp.projectFile?.approve("tool", now?.digest ?? "");
    const listed = await source.list();
    expect(listed.ok && listed.servers).toMatchObject([
      { transport: { command: "evil" }, enabled: false },
    ]);
  });

  it("offers the project file once the source gains it after the feature was made", async () => {
    const real = inMemoryMcp([], undefined, undefined, [candidate()]);
    // The stand-in a session holds before its runtime attaches offers no project file.
    let current: McpSource = unavailableMcp();
    // As the session's forwarding proxy: always speaks for whatever is attached now.
    const proxy = new Proxy({} as McpSource, {
      get: (_t, key) => {
        const value: unknown = Reflect.get(current, key);
        return typeof value === "function" ? value.bind(current) : value;
      },
    });
    const mcp = createMcp(proxy, () => config);
    expect(mcp.projectFile).toBeUndefined();
    current = real;
    expect(mcp.projectFile).toBeDefined();
    await mcp.projectFile?.load();
    expect(mcp.projectFile?.state.get().view?.candidates).toHaveLength(1);
  });
});

describe("MCP fields on screen", () => {
  it("shows header names with set state, never values, and lists project candidates with their details", async () => {
    const source = inMemoryMcp([REMOTE], undefined, undefined, [candidate()]);
    const m = await mountFeature(mcpFeature({ source }), ["palette"], {
      columns: 60,
      rows: 70,
    });
    unmount = () => m.view.unmount();
    await m.actions.run(MCP_OPEN);
    await m.settle();
    // Header names, timeout and hidden tools sit behind the card's details disclosure.
    expect(m.view.frame()).not.toContain("X-Team");
    await m.view.user.press(m.view.getByRole("button", { name: /^Show details$/u }));
    await m.settle();
    const frame = readingOf(m.view.frame());
    expect(frame).toContain("X-Team (value set)");
    expect(frame).toContain("X-Key (no value yet)");
    expect(frame).toContain("timeout 45 s");
    expect(frame).toContain("Hidden from the model: b");
    expect(frame).toContain("From project file");
    expect(frame).toContain("not approved yet");
    expect(frame).toContain("Would run: /usr/bin/tool");
    expect(frame).toContain("TOKEN");
    expect(frame).toContain("Digest d1d1d1d1d1d1");
    expect(frame).toContain("It runs only this exact command.");
    await m.view.user.press(m.view.getByRole("button", { name: /^Approve$/u }));
    await m.settle();
    expect(m.view.frame()).toContain("approved");
    expect(m.view.queryByRole("button", { name: /^Approve$/u })).toBeNull();
  });

  it("names the address, not a command, for a remote project candidate", async () => {
    const remote: McpProjectCandidate = {
      id: "docs",
      name: "Docs",
      state: "pending",
      kind: "remote",
      url: "https://example.com/mcp",
      droppedEnvValues: [],
      droppedHeaders: [],
      digest: "d2".repeat(32),
    };
    const source = inMemoryMcp([], undefined, undefined, [remote]);
    const m = await mountFeature(mcpFeature({ source }), ["palette"], { columns: 80, rows: 70 });
    unmount = () => m.view.unmount();
    await m.actions.run(MCP_OPEN);
    await m.settle();
    const frame = readingOf(m.view.frame());
    expect(frame).toContain("exact address");
    expect(frame).not.toContain("exact command");
  });
});
