import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import { encodeMessage, type JsonRpcMessage, MessageBuffer } from "./rpc.ts";
import {
  applyTextEdits,
  applyWorkspaceEdit,
  type FileIO,
  formatLocation,
  pathToUri,
  uriToPath,
  type WorkspaceEdit,
} from "./edits.ts";
import { LspClient, type Transport } from "./client.ts";
import extension, { type CodeIntelBackend, registerCodeIntel, SpawnBackend } from "./index.ts";

describe("code-intel rpc framing", () => {
  it("roundtrips a message", () => {
    const buffer = new MessageBuffer();
    const [decoded] = buffer.append(encodeMessage({ id: 1, method: "ping", params: { a: 1 } }));
    expect(decoded?.method).toBe("ping");
    expect(decoded?.params).toEqual({ a: 1 });
  });

  it("reassembles a message split across chunks", () => {
    const framed = encodeMessage({ id: 2, result: { ok: true } });
    const buffer = new MessageBuffer();
    expect(buffer.append(framed.subarray(0, 10))).toHaveLength(0);
    const [decoded] = buffer.append(framed.subarray(10));
    expect(decoded?.result).toEqual({ ok: true });
  });

  it("decodes two concatenated messages", () => {
    const two = Buffer.concat([encodeMessage({ id: 1 }), encodeMessage({ id: 2 })]);
    expect(new MessageBuffer().append(two)).toHaveLength(2);
  });
});

describe("code-intel edits", () => {
  it("applies text edits back-to-front", () => {
    const out = applyTextEdits("export const oldName = 1;\n", [
      {
        range: { start: { line: 0, character: 13 }, end: { line: 0, character: 20 } },
        newText: "newName",
      },
    ]);
    expect(out).toBe("export const newName = 1;\n");
  });

  it("applies a cross-file workspace edit (rename with import propagation)", () => {
    const files = new Map<string, string>([
      ["/proj/a.ts", "export const oldName = 1;\n"],
      ["/proj/b.ts", 'import { oldName } from "./a";\n'],
    ]);
    const io: FileIO = {
      read: (p) => files.get(p) ?? "",
      write: (p, c) => {
        files.set(p, c);
      },
    };
    const edit: WorkspaceEdit = {
      documentChanges: [
        {
          textDocument: { uri: pathToUri("/proj/a.ts") },
          edits: [
            {
              range: { start: { line: 0, character: 13 }, end: { line: 0, character: 20 } },
              newText: "newName",
            },
          ],
        },
        {
          textDocument: { uri: pathToUri("/proj/b.ts") },
          edits: [
            {
              range: { start: { line: 0, character: 9 }, end: { line: 0, character: 16 } },
              newText: "newName",
            },
          ],
        },
      ],
    };
    const changed = applyWorkspaceEdit(edit, io);
    expect(changed).toEqual(["/proj/a.ts", "/proj/b.ts"]);
    expect(files.get("/proj/a.ts")).toBe("export const newName = 1;\n");
    expect(files.get("/proj/b.ts")).toBe('import { newName } from "./a";\n');
  });

  it("roundtrips uri<->path and formats locations", () => {
    expect(uriToPath(pathToUri("/a/b c.ts"))).toBe("/a/b c.ts");
    expect(
      formatLocation({
        uri: pathToUri("/a/b.ts"),
        range: { start: { line: 4, character: 2 }, end: { line: 4, character: 6 } },
      }),
    ).toBe("/a/b.ts:5:3");
  });
});

/** In-memory transport that answers requests via a scripted handler. */
function fakeTransport(handler: (msg: JsonRpcMessage) => JsonRpcMessage | undefined): {
  transport: Transport;
  push: (msg: JsonRpcMessage) => void;
} {
  let sink: ((chunk: Buffer) => void) | undefined;
  const transport: Transport = {
    send: (data) => {
      for (const msg of new MessageBuffer().append(data)) {
        const response = handler(msg);
        if (response !== undefined) sink?.(encodeMessage(response));
      }
    },
    onData: (h) => {
      sink = h;
    },
    dispose: () => {},
  };
  return { transport, push: (msg) => sink?.(encodeMessage(msg)) };
}

describe("code-intel LspClient", () => {
  it("correlates requests with responses", async () => {
    const { transport } = fakeTransport((msg) => {
      if (msg.method === "initialize") return { id: msg.id, result: { capabilities: {} } };
      if (msg.method === "textDocument/rename") {
        return { id: msg.id, result: { changes: {} } as WorkspaceEdit };
      }
      return undefined;
    });
    const client = new LspClient(transport);
    await expect(client.initialize(pathToUri("/proj"))).resolves.toBeUndefined();
    const edit = await client.rename(pathToUri("/proj/a.ts"), { line: 0, character: 0 }, "X");
    expect(edit).toEqual({ changes: {} });
  });

  it("collects published diagnostics", async () => {
    const { transport, push } = fakeTransport(() => undefined);
    const client = new LspClient(transport);
    const uri = pathToUri("/proj/a.ts");
    push({
      method: "textDocument/publishDiagnostics",
      params: {
        uri,
        diagnostics: [
          {
            range: { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } },
            message: "boom",
            severity: 1,
          },
        ],
      },
    });
    const diags = await client.waitForDiagnostics(uri, 50);
    expect(diags[0]?.message).toBe("boom");
  });
});

function fakeBackend(): CodeIntelBackend {
  return {
    diagnostics: async () => ({
      uri: pathToUri("/proj/a.ts"),
      items: [
        {
          range: { start: { line: 2, character: 4 }, end: { line: 2, character: 8 } },
          message: "boom",
          severity: 1,
        },
      ],
    }),
    rename: async () => ["/proj/a.ts", "/proj/b.ts"],
    definitions: async () => [
      {
        uri: pathToUri("/proj/a.ts"),
        range: { start: { line: 0, character: 6 }, end: { line: 0, character: 9 } },
      },
    ],
    references: async () => [],
    dispose: () => {},
  };
}

describe("code-intel tool", () => {
  it("dispatches ops through the backend", async () => {
    const h = createHarness();
    registerCodeIntel(h.pi, () => fakeBackend());

    const diags = await h.callTool("code_intel", { op: "diagnostics", path: "a.ts" });
    expect(diags.content[0]?.text).toContain("boom");
    expect(diags.content[0]?.text).toContain("a.ts:3:5");

    const rename = await h.callTool("code_intel", {
      op: "rename",
      path: "a.ts",
      line: 0,
      character: 6,
      newName: "X",
    });
    expect(rename.content[0]?.text).toContain("2 file(s)");

    const defs = await h.callTool("code_intel", {
      op: "defs",
      path: "a.ts",
      line: 0,
      character: 6,
    });
    expect(defs.content[0]?.text).toContain("a.ts:1:7");

    const refs = await h.callTool("code_intel", {
      op: "refs",
      path: "a.ts",
      line: 0,
      character: 6,
    });
    expect(refs.content[0]?.text).toBe("no refs");
  });

  it("errors on missing rename/position args", async () => {
    const h = createHarness();
    registerCodeIntel(h.pi, () => fakeBackend());
    expect(
      (await h.callTool("code_intel", { op: "rename", path: "a.ts", line: 0, character: 0 }))
        .isError,
    ).toBe(true);
    expect((await h.callTool("code_intel", { op: "defs", path: "a.ts" })).isError).toBe(true);
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });
});

/** Run `body` with JARDOPI_TS_LSP pointing at `command`, restoring the env after. */
async function withLspCommand(command: string, body: () => Promise<void>): Promise<void> {
  const saved = process.env["JARDOPI_TS_LSP"];
  process.env["JARDOPI_TS_LSP"] = command;
  try {
    await body();
  } finally {
    if (saved === undefined) delete process.env["JARDOPI_TS_LSP"];
    else process.env["JARDOPI_TS_LSP"] = saved;
  }
}

describe("code-intel spawn failure (real SpawnBackend)", () => {
  it("returns a tool error, not a crash, when the server binary is missing", async () => {
    await withLspCommand("/nonexistent/jardopi-missing-lsp", async () => {
      const h = createHarness();
      registerCodeIntel(h.pi, (root) => new SpawnBackend(root));
      const result = await h.callTool("code_intel", { op: "diagnostics", path: "a.ts" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("not found");
      expect(result.content[0]?.text).toContain("JARDOPI_TS_LSP");
      // Failure is cached: no respawn attempt, same error again.
      const again = await h.callTool("code_intel", {
        op: "defs",
        path: "a.ts",
        line: 0,
        character: 0,
      });
      expect(again.isError).toBe(true);
      expect(again.content[0]?.text).toContain("not found");
    });
  });

  it("returns a tool error when the server exits before initializing", async () => {
    await withLspCommand("true", async () => {
      const h = createHarness();
      registerCodeIntel(h.pi, (root) => new SpawnBackend(root));
      const result = await h.callTool("code_intel", { op: "diagnostics", path: "a.ts" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("exited unexpectedly");
    });
  });
});
