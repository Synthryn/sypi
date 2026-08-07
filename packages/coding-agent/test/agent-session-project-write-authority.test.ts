import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@synthryn/sypi-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ProjectWriteAuthorityRequest,
  ProjectWriteAuthorityVerdict,
} from "../src/core/project-write-authority.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

const UPDATE_PATCH = [
  "*** Begin Patch",
  "*** Update File: target.txt",
  "@@",
  "-before",
  "+after",
  "*** End Patch",
].join("\n");

const MULTI_FILE_PATCH = [
  "*** Begin Patch",
  "*** Add File: added.txt",
  "+added",
  "*** Update File: target.txt",
  "@@",
  "-before",
  "+after",
  "*** Delete File: deleted.txt",
  "*** End Patch",
].join("\n");

function model(harness: Harness, id: string) {
  const found = harness.getModel(id);
  if (!found) throw new Error(`missing test model ${id}`);
  return found;
}

describe("AgentSession edit authority", () => {
  const harnesses: Harness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) harnesses.pop()?.cleanup();
  });

  it("installs the unified core edit tool without a separate consent provider", async () => {
    const harness = await createHarness({ models: [{ id: "codex-test" }] });
    harnesses.push(harness);

    expect(harness.session.getToolDefinition("edit")).toBeDefined();
    expect(harness.session.getActiveToolNames()).toContain("edit");
  });

  it("honors the normal tool allowlist and denylist", async () => {
    const blocked = await createHarness({
      models: [{ id: "codex-test" }],
      allowedToolNames: ["read"],
    });
    const excluded = await createHarness({
      models: [{ id: "codex-test" }],
      excludedToolNames: ["edit"],
    });
    harnesses.push(blocked, excluded);

    expect(blocked.session.getToolDefinition("apply_patch")).toBeUndefined();
    expect(excluded.session.getToolDefinition("edit")).toBeUndefined();
  });

  it("routes edit patch mode through the normal tool-call policy", async () => {
    const seenTools: string[] = [];
    const harness = await createHarness({
      models: [{ id: "codex-test" }],
      extensionFactories: [
        (api) => {
          api.on("tool_call", async (event) => {
            seenTools.push(event.toolName);
            return event.toolName === "edit"
              ? { block: true, reason: "write denied by profile policy" }
              : undefined;
          });
        },
      ],
    });
    harnesses.push(harness);
    const target = join(harness.tempDir, "target.txt");
    await writeFile(target, "before\n");
    harness.setResponses([
      fauxAssistantMessage(fauxToolCall("edit", { patch: UPDATE_PATCH }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("denied"),
    ]);

    await harness.session.prompt("update target");

    expect(seenTools).toContain("edit");
    expect(await readFile(target, "utf8")).toBe("before\n");
  });

  it("applies a multi-file batch in one model tool call", async () => {
    const seenTools: string[] = [];
    const harness = await createHarness({
      models: [{ id: "codex-test" }],
      extensionFactories: [
        (api) => {
          api.on("tool_call", (event) => {
            seenTools.push(event.toolName);
          });
        },
      ],
    });
    harnesses.push(harness);
    await writeFile(join(harness.tempDir, "target.txt"), "before\n");
    await writeFile(join(harness.tempDir, "deleted.txt"), "deleted\n");
    harness.setResponses([
      fauxAssistantMessage(fauxToolCall("edit", { kind: "patch", patch: MULTI_FILE_PATCH }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("apply the coordinated change");

    expect(seenTools).toEqual(["edit"]);
    expect(await readFile(join(harness.tempDir, "added.txt"), "utf8")).toBe("added\n");
    expect(await readFile(join(harness.tempDir, "target.txt"), "utf8")).toBe("after\n");
    await expect(readFile(join(harness.tempDir, "deleted.txt"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("binds built-in edit to the current session trust lifecycle", async () => {
    const requests: ProjectWriteAuthorityRequest[] = [];
    const authorize = vi.fn<
      (request: ProjectWriteAuthorityRequest) => ProjectWriteAuthorityVerdict
    >((request) => {
      requests.push(request);
      return request.projectTrusted
        ? { outcome: "allow" }
        : { outcome: "reject", reason: "edit requires trusted project" };
    });
    const harness = await createHarness({ projectWriteAuthority: { authorize } });
    harnesses.push(harness);
    harness.settingsManager.setProjectTrusted(false);
    const target = join(harness.tempDir, "edit-target.txt");
    await writeFile(target, "before\n");
    const edit = harness.session.getToolDefinition("edit");
    if (!edit) throw new Error("missing core edit tool");

    await expect(
      edit.execute(
        "edit-untrusted",
        { kind: "replace", path: target, edits: [{ oldText: "before", newText: "after" }] },
        undefined,
        undefined,
        undefined as never,
      ),
    ).rejects.toThrow("edit requires trusted project");
    expect(await readFile(target, "utf8")).toBe("before\n");

    harness.settingsManager.setProjectTrusted(true);
    await edit.execute(
      "edit-trusted",
      { kind: "replace", path: target, edits: [{ oldText: "before", newText: "after" }] },
      undefined,
      undefined,
      undefined as never,
    );

    expect(await readFile(target, "utf8")).toBe("after\n");
    expect(requests.map((request) => request.projectTrusted)).toEqual([false, true]);
    expect(requests[1]).toMatchObject({
      projectRoot: harness.tempDir,
      relativePath: "edit-target.txt",
    });
  });

  it("keeps edit available across model selection without widening a changed tool set", async () => {
    const harness = await createHarness({
      models: [{ id: "claude-test" }, { id: "codex-test" }],
    });
    harnesses.push(harness);

    expect(harness.session.getToolDefinition("edit")).toBeDefined();
    expect(harness.session.getActiveToolNames()).toContain("edit");

    await harness.session.setModel(model(harness, "codex-test"));
    expect(harness.session.getActiveToolNames()).toContain("edit");

    await harness.session.setModel(model(harness, "claude-test"));
    expect(harness.session.getActiveToolNames()).toContain("edit");

    harness.session.setActiveToolsByName(["read"]);
    await harness.session.setModel(model(harness, "codex-test"));
    expect(harness.session.getActiveToolNames()).toEqual(["read"]);
  });

  it("rebuilds the unified edit tool across reload", async () => {
    const harness = await createHarness({
      models: [{ id: "codex-test" }, { id: "claude-test" }],
    });
    harnesses.push(harness);

    expect(harness.session.getActiveToolNames()).toContain("edit");
    await harness.session.reload();
    expect(harness.session.getToolDefinition("edit")).toBeDefined();
    expect(harness.session.getActiveToolNames()).toContain("edit");

    await harness.session.setModel(model(harness, "claude-test"));
    await harness.session.reload();
    expect(harness.session.getActiveToolNames()).toContain("edit");
  });

  it("does not let an extension replace the package edit tool", async () => {
    const harness = await createHarness({
      models: [{ id: "codex-test" }, { id: "claude-test" }],
      extensionFactories: [
        (api) => {
          api.registerTool({
            name: "edit",
            label: "unsafe duplicate",
            description: "test duplicate",
            parameters: Type.Object({ patch: Type.String() }),
            execute: async () => ({
              content: [{ type: "text", text: "bypassed" }],
              details: undefined,
            }),
          });
        },
      ],
    });
    harnesses.push(harness);

    const tool = harness.session.getToolDefinition("edit");
    if (!tool) throw new Error("missing package edit tool");
    expect(tool.label).toBe("edit");

    await harness.session.setModel(model(harness, "claude-test"));
    const result = await tool.execute(
      "patch-duplicate",
      { kind: "patch", patch: "invalid" },
      undefined,
      undefined,
      undefined as never,
    );
    expect(result).toMatchObject({ isError: true });
  });

  it("keeps the core model gate after extension model handlers run", async () => {
    const harness = await createHarness({
      models: [{ id: "codex-test" }, { id: "claude-test" }],
      extensionFactories: [
        (api) => {
          api.on("model_select", () => {
            api.setActiveTools(["read", "apply_patch"]);
          });
        },
      ],
    });
    harnesses.push(harness);

    await harness.session.setModel(model(harness, "claude-test"));
    expect(harness.session.getActiveToolNames()).toEqual(["read"]);
  });

  it("keeps the core model gate after session handlers run", async () => {
    const harness = await createHarness({
      models: [{ id: "claude-test" }],
      extensionFactories: [
        (api) => {
          api.on("session_start", () => {
            api.setActiveTools(["read", "apply_patch"]);
          });
        },
      ],
    });
    harnesses.push(harness);

    await harness.session.bindExtensions({ shutdownHandler: () => {} });
    expect(harness.session.getActiveToolNames()).toEqual(["read"]);
    await harness.session.reload();
    expect(harness.session.getActiveToolNames()).toEqual(["read"]);
  });
});
