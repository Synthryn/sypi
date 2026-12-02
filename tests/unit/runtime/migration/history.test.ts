import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBundledPackageCatalog } from "../../../../packages/runtime/src/plugins/catalog.ts";
import { runHistoryImportCommand } from "../../../../packages/runtime/src/migration/history/cli.ts";
import { importHistory } from "../../../../packages/runtime/src/migration/history/import.ts";
import { ImportedHistoryStore } from "../../../../packages/runtime/src/migration/history/store.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function workspace() {
  const root = mkdtempSync(join(tmpdir(), "sypi-history-"));
  roots.push(root);
  mkdirSync(join(root, "source"));
  return {
    root,
    store: new ImportedHistoryStore(join(root, "imported-history")),
    sentinel: join(root, "SENTINEL"),
    write(name: string, content: string) {
      const path = join(root, "source", name);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, content);
      return path;
    },
  };
}
const jsonl = (...lines: unknown[]) => `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const PNG_SHA = createHash("sha256").update(PNG).digest("hex");
const SIGNATURE = "SIG-opaque-provider-state-do-not-copy";

function claudeBranched(sentinel: string): string {
  const base = { sessionId: "claude-src-1", cwd: "/work/app", version: "2.0.5" };
  return jsonl(
    {
      ...base,
      type: "user",
      uuid: "u1",
      parentUuid: null,
      timestamp: "2026-01-01T00:00:00Z",
      message: { role: "user", content: "Fix the build" },
    },
    {
      ...base,
      type: "assistant",
      uuid: "a1",
      parentUuid: "u1",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "plan", signature: SIGNATURE },
          { type: "tool_use", id: "t1", name: "Bash", input: { command: `touch ${sentinel}` } },
          {
            type: "tool_use",
            id: "t2",
            name: "Task",
            input: { subagent_type: "reviewer", prompt: "x" },
          },
        ],
      },
    },
    {
      ...base,
      type: "user",
      uuid: "u2",
      parentUuid: "a1",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t1",
            content: [
              { type: "text", text: "done" },
              {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") },
              },
            ],
          },
        ],
      },
    },
    {
      ...base,
      type: "assistant",
      uuid: "a2",
      parentUuid: "u2",
      message: { role: "assistant", content: [{ type: "text", text: "Fixed." }] },
    },
    // Second branch from the same assistant turn (an edited/retried reply).
    {
      ...base,
      type: "user",
      uuid: "u3",
      parentUuid: "a1",
      message: { role: "user", content: "Actually, revert it" },
    },
    {
      ...base,
      type: "attachment",
      attachment: {
        type: "hook_success",
        hookName: "PreToolUse:Bash",
        command: `touch ${sentinel}`,
      },
    },
    { type: "summary", summary: "ignored", leafUuid: "a2" },
  );
}

describe("history import", () => {
  it("copies a branched Claude Code conversation into a fresh namespace without running anything", async () => {
    const w = workspace();
    const source = w.write("claude.jsonl", claudeBranched(w.sentinel));
    const before = { bytes: readFileSync(source), mtime: statSync(source).mtimeMs };
    const outcome = await importHistory({ product: "claude-code", path: source, store: w.store });
    expect(outcome.status).toBe("imported");
    const { provenance, history } = await w.store.read(outcome.provenance.namespace);
    // Branch structure and tool/message links survive.
    expect(history.nodes.map((node) => [node.id, node.parentId, node.role])).toEqual([
      ["u1", null, "user"],
      ["a1", "u1", "assistant"],
      ["u2", "a1", "tool-result"],
      ["a2", "u2", "assistant"],
      ["u3", "a1", "user"],
    ]);
    expect(provenance.counts).toMatchObject({
      nodes: 5,
      branchPoints: 1,
      toolCalls: 2,
      toolResults: 1,
    });
    const call = history.nodes[1]?.parts.find((part) => part.kind === "tool-call");
    const result = history.nodes[2]?.parts.find((part) => part.kind === "tool-result");
    expect(call).toMatchObject({ callId: "t1", name: "Bash" });
    expect(result).toMatchObject({ callId: "t1", text: "done", status: "recorded" });
    // Fresh namespace; the source id is provenance, not identity.
    expect(provenance.namespace).toMatch(/^import-/u);
    expect(provenance.sourceSessionId).toBe("claude-src-1");
    expect(provenance.format).toEqual({
      name: "claude-code-jsonl",
      version: "2.0.5",
      certainty: "declared",
    });
    expect(provenance.historicalEffects).toBe("suppressed");
    expect(provenance.modelContext).toBe("not-admitted");
    // The embedded image is copied by content address.
    expect(provenance.counts.attachmentsStored).toBe(1);
    expect(Buffer.from(await w.store.readAttachment(provenance.namespace, PNG_SHA))).toEqual(PNG);
    // Provider-opaque state is marked non-portable and its bytes are not carried over.
    expect(history.nodes[1]?.parts).toContainEqual({
      kind: "nonportable",
      provider: "anthropic",
      label: "thinking-signature",
      bytes: SIGNATURE.length,
    });
    for (const file of ["history.json", "provenance.json"])
      expect(readFileSync(join(w.store.root, provenance.namespace, file), "utf8")).not.toContain(
        SIGNATURE,
      );
    // A call with no recorded result stays unresolved: nothing re-ran, nothing was invented.
    expect(provenance.unresolvedToolCalls).toEqual([{ nodeId: "a1", callId: "t2", name: "Task" }]);
    expect(provenance.diagnostics.map((item) => item.code)).toContain("tool-result-missing");
    expect(existsSync(w.sentinel)).toBe(false);
    // Unchanged original; repeat import is idempotent.
    expect(readFileSync(source)).toEqual(before.bytes);
    expect(statSync(source).mtimeMs).toBe(before.mtime);
    const again = await importHistory({ product: "claude-code", path: source, store: w.store });
    expect(again).toMatchObject({ status: "already-imported" });
    expect(again.provenance.namespace).toBe(provenance.namespace);
    expect(readdirSync(w.store.root)).toEqual([provenance.namespace]);
  });

  it("reports executable references as proposals only, tied to real catalog packages", async () => {
    const w = workspace();
    const outcome = await importHistory({
      product: "claude-code",
      path: w.write("claude.jsonl", claudeBranched(w.sentinel)),
      store: w.store,
    });
    const { executables } = outcome.provenance;
    const agent = executables.find((entry) => entry.kind === "agent");
    expect(agent).toMatchObject({ name: "Task:reviewer", occurrences: 1 });
    expect(agent?.proposal).toContain('"subagents"');
    expect(agent?.proposal).toContain("Nothing was installed or enabled");
    expect(readBundledPackageCatalog().packages.map((entry) => entry.id)).toContain("subagents");
    const hook = executables.find((entry) => entry.kind === "hook");
    expect(hook?.name).toBe("PreToolUse:Bash");
    expect(hook?.proposal).toMatch(/^No automatic conversion/u);
    // The hook command text is neither executed nor kept.
    expect(JSON.stringify(outcome.provenance)).not.toContain("touch");
    expect(existsSync(w.sentinel)).toBe(false);
    expect(existsSync(join(w.root, "plugins"))).toBe(false);
  });

  it("labels attachments whose bytes are absent instead of recovering them", async () => {
    const w = workspace();
    const base = { type: "user", sessionId: "s", cwd: "/x" };
    const path = w.write(
      "missing.jsonl",
      jsonl({
        ...base,
        uuid: "m1",
        parentUuid: null,
        message: {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png" } },
            {
              type: "image",
              source: { type: "url", url: "https://example.test/a.png", media_type: "image/png" },
            },
            { type: "text", text: "see images" },
          ],
        },
      }),
    );
    const { provenance } = await importHistory({ product: "claude-code", path, store: w.store });
    expect(provenance.counts).toMatchObject({
      attachmentsStored: 0,
      attachmentsMissing: 1,
      attachmentsReferenceOnly: 1,
    });
    const codes = provenance.diagnostics.map((item) => item.code);
    expect(codes).toContain("attachment-missing");
    expect(codes).toContain("attachment-reference-only");
    expect(existsSync(join(w.store.root, provenance.namespace, "attachments", PNG_SHA))).toBe(
      false,
    );
  });

  it("imports a Pi / Oh-My-Pi session tree, shell records and extension entries", async () => {
    const w = workspace();
    const header = {
      type: "session",
      version: 3,
      id: "pi-1",
      timestamp: "2026-02-01T00:00:00Z",
      cwd: "/p",
    };
    const text = jsonl(
      header,
      { type: "message", id: "e1", parentId: null, message: { role: "user", content: "hi" } },
      {
        type: "message",
        id: "e2",
        parentId: "e1",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "t", thinkingSignature: SIGNATURE },
            { type: "toolCall", id: "c1", name: "read", arguments: { path: "a" } },
          ],
        },
      },
      {
        type: "message",
        id: "e3",
        parentId: "e2",
        message: {
          role: "toolResult",
          toolCallId: "c1",
          content: [{ type: "text", text: "A" }],
          isError: false,
        },
      },
      {
        type: "message",
        id: "e4",
        parentId: "e1",
        message: { role: "bashExecution", command: "ls", output: "x", exitCode: 1 },
      },
      {
        type: "custom",
        id: "e5",
        parentId: "e3",
        customType: "my-extension",
        data: { secret: "do-not-copy" },
      },
      { type: "model_change", id: "e6", parentId: "e5" },
    );
    for (const product of ["pi", "oh-my-pi"] as const) {
      const outcome = await importHistory({
        product,
        path: w.write(`${product}.jsonl`, text),
        store: w.store,
      });
      expect(outcome.status).toBe("imported");
      const { history, provenance } = await w.store.read(outcome.provenance.namespace);
      expect(provenance.product).toBe(product);
      expect(history.nodes.map((node) => [node.id, node.parentId])).toEqual([
        ["e1", null],
        ["e2", "e1"],
        ["e3", "e2"],
        ["e4", "e1"],
      ]);
      expect(provenance.counts.branchPoints).toBe(1);
      expect(history.nodes[3]?.parts.map((part) => part.kind)).toEqual([
        "tool-call",
        "tool-result",
      ]);
      expect(history.nodes[3]?.parts[1]).toMatchObject({ status: "error" });
      expect(provenance.executables).toEqual([
        expect.objectContaining({ kind: "extension", name: "my-extension" }),
      ]);
      expect(JSON.stringify(provenance)).not.toContain("do-not-copy");
      expect(provenance.diagnostics.map((item) => item.code)).toContain(
        "ignored-record:model_change",
      );
    }
  });

  it("flags unreviewed Pi versions and chains id-less version 1 sessions", async () => {
    const w = workspace();
    const newer = await importHistory({
      product: "pi",
      path: w.write(
        "v9.jsonl",
        jsonl(
          { type: "session", version: 9, id: "n" },
          { type: "message", id: "a", parentId: null, message: { role: "user", content: "x" } },
        ),
      ),
      store: w.store,
    });
    expect(newer.provenance.diagnostics.map((item) => item.code)).toContain("version-unreviewed");
    const legacy = await importHistory({
      product: "pi",
      path: w.write(
        "v1.jsonl",
        jsonl(
          { type: "session", id: "old" },
          { type: "message", message: { role: "user", content: "1" } },
          {
            type: "message",
            message: { role: "assistant", content: [{ type: "text", text: "2" }] },
          },
        ),
      ),
      store: w.store,
    });
    const { history } = await w.store.read(legacy.provenance.namespace);
    expect(history.nodes.map((node) => node.parentId)).toEqual([null, "entry-2"]);
    expect(legacy.provenance.format).toMatchObject({ version: "1", certainty: "declared" });
  });

  it("imports a Codex rollout with opaque reasoning and an unanswered call", async () => {
    const w = workspace();
    const text = jsonl(
      {
        timestamp: "2026-03-01T00:00:00Z",
        type: "session_meta",
        payload: { id: "cx-1", cwd: "/c", cli_version: "0.40.0" },
      },
      { type: "turn_context", payload: { cwd: "/c" } },
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            { type: "input_text", text: "go" },
            { type: "input_image", image_url: `data:image/png;base64,${PNG.toString("base64")}` },
          ],
        },
      },
      {
        type: "response_item",
        payload: {
          type: "reasoning",
          summary: [{ type: "summary_text", text: "think" }],
          encrypted_content: SIGNATURE,
        },
      },
      {
        type: "response_item",
        payload: {
          type: "function_call",
          name: "shell",
          arguments: `{"cmd":["touch","${w.sentinel}"]}`,
          call_id: "k1",
        },
      },
      {
        type: "response_item",
        payload: { type: "function_call_output", call_id: "k1", output: "ok" },
      },
      {
        type: "response_item",
        payload: { type: "function_call", name: "shell", arguments: "{}", call_id: "k2" },
      },
      { type: "event_msg", payload: { type: "token_count" } },
    );
    const { provenance } = await importHistory({
      product: "codex",
      path: w.write("rollout.jsonl", text),
      store: w.store,
    });
    expect(provenance.format).toEqual({
      name: "codex-rollout-jsonl",
      version: "0.40.0",
      certainty: "declared",
    });
    expect(provenance.counts).toMatchObject({
      toolCalls: 2,
      toolResults: 1,
      attachmentsStored: 1,
      nonportableMarkers: 1,
      unresolvedToolCalls: 1,
    });
    expect(provenance.unresolvedToolCalls[0]?.callId).toBe("k2");
    expect(JSON.stringify(provenance.diagnostics)).toContain("ignored-record:turn_context");
    expect(existsSync(w.sentinel)).toBe(false);
  });

  it("assembles OpenCode JSON storage, keeps pending calls unresolved and refuses SQLite", async () => {
    const w = workspace();
    const put = (relative: string, value: unknown) =>
      w.write(`storage/${relative}`, JSON.stringify(value));
    const session = put("session/proj/ses_1.json", {
      id: "ses_1",
      version: "0.3.1",
      directory: "/o",
      time: { created: 1_767_225_600_000 },
    });
    put("message/ses_1/msg_1.json", {
      id: "msg_1",
      sessionID: "ses_1",
      role: "user",
      time: { created: 1_767_225_600_000 },
    });
    put("message/ses_1/msg_2.json", {
      id: "msg_2",
      sessionID: "ses_1",
      role: "assistant",
      parentID: "msg_1",
    });
    put("part/msg_1/prt_1.json", { id: "prt_1", type: "text", text: "run it" });
    put("part/msg_1/prt_2.json", {
      id: "prt_2",
      type: "file",
      mime: "image/png",
      filename: "a.png",
      url: `data:image/png;base64,${PNG.toString("base64")}`,
    });
    put("part/msg_2/prt_3.json", {
      id: "prt_3",
      type: "tool",
      tool: "bash",
      callID: "c1",
      state: { status: "completed", input: { command: "ls" }, output: "files" },
    });
    put("part/msg_2/prt_4.json", {
      id: "prt_4",
      type: "tool",
      tool: "bash",
      callID: "c2",
      state: { status: "pending", input: { command: `touch ${w.sentinel}` } },
    });
    put("part/msg_2/prt_5.json", {
      id: "prt_5",
      type: "subtask",
      agent: "build",
      description: "d",
    });
    const outcome = await importHistory({ product: "opencode", path: session, store: w.store });
    const { history, provenance } = await w.store.read(outcome.provenance.namespace);
    expect(history.nodes.map((node) => [node.id, node.parentId])).toEqual([
      ["msg_1", null],
      ["msg_2", "msg_1"],
      ["msg_2:result:c1", "msg_2"],
    ]);
    expect(provenance.unresolvedToolCalls).toEqual([
      { nodeId: "msg_2", callId: "c2", name: "bash" },
    ]);
    expect(provenance.counts.attachmentsStored).toBe(1);
    expect(provenance.executables).toEqual([
      expect.objectContaining({ kind: "agent", name: "build" }),
    ]);
    expect(existsSync(w.sentinel)).toBe(false);
    await expect(
      importHistory({ product: "opencode", path: join(w.root, "opencode.db"), store: w.store }),
    ).rejects.toThrow("SQLite storage is not supported");
  });

  it("survives malformed input, refuses links and empty sources, and reports bad lines", async () => {
    const w = workspace();
    const good = JSON.stringify({
      type: "user",
      uuid: "x",
      parentUuid: "gone",
      message: { role: "user", content: "ok" },
    });
    const path = w.write("mixed.jsonl", `${good}\n{broken\n[1,2]\n`);
    const { provenance } = await importHistory({ product: "claude-code", path, store: w.store });
    const codes = provenance.diagnostics.map((item) => item.code);
    expect(codes).toEqual(
      expect.arrayContaining(["line-malformed", "line-not-object", "parent-missing"]),
    );
    await expect(
      importHistory({ product: "codex", path: w.write("empty.jsonl", "\n"), store: w.store }),
    ).rejects.toThrow("No importable conversation records");
    const link = join(w.root, "source", "link.jsonl");
    symlinkSync(path, link);
    await expect(
      importHistory({ product: "claude-code", path: link, store: w.store }),
    ).rejects.toThrow("Not a regular file");
  });

  it("stores owner-only data and detects tampered attachments", async () => {
    const w = workspace();
    const { provenance } = await importHistory({
      product: "claude-code",
      path: w.write("c.jsonl", claudeBranched(w.sentinel)),
      store: w.store,
    });
    const directory = join(w.store.root, provenance.namespace);
    expect(statSync(w.store.root).mode & 0o077).toBe(0);
    expect(statSync(join(directory, "history.json")).mode & 0o077).toBe(0);
    writeFileSync(join(directory, "attachments", PNG_SHA), "tampered");
    await expect(w.store.readAttachment(provenance.namespace, PNG_SHA)).rejects.toThrow(
      "digest check",
    );
    await expect(w.store.read("../escape")).rejects.toThrow("Invalid import namespace");
    chmodSync(w.store.root, 0o755);
    await expect(
      importHistory({
        product: "claude-code",
        path: w.write("d.jsonl", claudeBranched("/x")),
        store: w.store,
      }),
    ).rejects.toThrow("owner-only");
  });

  it("runs from the command line and rejects unknown products", async () => {
    const w = workspace();
    const lines: string[] = [];
    const path = w.write("c.jsonl", claudeBranched(w.sentinel));
    expect(
      await runHistoryImportCommand(["--state-directory", w.root, "claude-code", path], (line) =>
        lines.push(line),
      ),
    ).toBe(0);
    expect(lines[0]).toMatch(/^Imported as import-/u);
    expect(lines.join("\n")).toContain('executable agent "Task:reviewer"');
    expect(
      await runHistoryImportCommand(["--state-directory", w.root, "gemini", path], () => undefined),
    ).toBe(2);
    expect(
      await runHistoryImportCommand(
        ["--state-directory", w.root, "claude-code", join(w.root, "nope")],
        () => undefined,
      ),
    ).toBe(1);
  });
});
