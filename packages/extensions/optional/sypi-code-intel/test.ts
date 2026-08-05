import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createHarness } from "../../../../test/harness.ts";
import { encodeMessage, type JsonRpcMessage, MessageBuffer } from "./src/rpc.ts";
import {
  applyTextEdits,
  applyWorkspaceEdit,
  type FileIO,
  formatLocation,
  pathToUri,
  uriToPath,
  type WorkspaceEdit,
} from "./src/edits.ts";
import { formatHover, formatInlayLabel, LspClient, type Transport } from "./src/client.ts";
import extension, {
  type CodeIntelBackend,
  type LanguageServer,
  registerCodeIntel,
  resetCodeIntelConfigWarnings,
  resolveCodeIntelConfig,
  serverFor,
  SpawnBackend,
} from "./src/index.ts";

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
      realpath: (p) => p,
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
    const changed = applyWorkspaceEdit(edit, "/proj", io);
    expect(changed).toEqual(["/proj/a.ts", "/proj/b.ts"]);
    expect(files.get("/proj/a.ts")).toBe("export const newName = 1;\n");
    expect(files.get("/proj/b.ts")).toBe('import { newName } from "./a";\n');
  });

  it("refuses malformed and non-file workspace edits before writing", () => {
    const writes: string[] = [];
    const io: FileIO = {
      realpath: (path) => path,
      read: () => "const oldName = 1;\n",
      write: (path) => {
        writes.push(path);
      },
    };
    const validEdit = {
      range: { start: { line: 0, character: 6 }, end: { line: 0, character: 13 } },
      newText: "newName",
    };

    expect(
      applyWorkspaceEdit({ changes: { "https://example.test/a.ts": [validEdit] } }, "/proj", io),
    ).toEqual([]);
    expect(
      applyWorkspaceEdit(
        { changes: { [pathToUri("/proj/a.ts")]: [{ ...validEdit, newText: 1 }] } },
        "/proj",
        io,
      ),
    ).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("refuses traversal and symlink escapes before writing an in-root edit", () => {
    const files = new Map([["/proj/a.ts", "const oldName = 1;\n"]]);
    const writes: string[] = [];
    const io: FileIO = {
      realpath: (path) => (path === "/proj/link.ts" ? "/outside/secret.ts" : path),
      read: (path) => files.get(path) ?? "",
      write: (path, content) => {
        writes.push(path);
        files.set(path, content);
      },
    };
    const edit = {
      changes: {
        [pathToUri("/proj/a.ts")]: [
          {
            range: { start: { line: 0, character: 6 }, end: { line: 0, character: 13 } },
            newText: "newName",
          },
        ],
        [pathToUri("/proj/link.ts")]: [
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            newText: "unsafe",
          },
        ],
      },
    };

    expect(applyWorkspaceEdit(edit, "/proj", io)).toEqual([]);
    expect(writes).toEqual([]);
    expect(files.get("/proj/a.ts")).toBe("const oldName = 1;\n");
  });

  it("rolls back every earlier file when a multi-file workspace edit write fails", () => {
    const files = new Map([
      ["/proj/a.ts", "const a = 1;\n"],
      ["/proj/b.ts", "const b = 1;\n"],
    ]);
    const io: FileIO = {
      realpath: (path) => path,
      read: (path) => files.get(path) ?? "",
      write: (path, content) => {
        if (path === "/proj/b.ts") throw new Error("disk full");
        files.set(path, content);
      },
    };
    const edit: WorkspaceEdit = {
      changes: {
        [pathToUri("/proj/a.ts")]: [
          {
            range: { start: { line: 0, character: 10 }, end: { line: 0, character: 11 } },
            newText: "2",
          },
        ],
        [pathToUri("/proj/b.ts")]: [
          {
            range: { start: { line: 0, character: 10 }, end: { line: 0, character: 11 } },
            newText: "2",
          },
        ],
      },
    };

    expect(applyWorkspaceEdit(edit, "/proj", io)).toEqual([]);
    expect(files.get("/proj/a.ts")).toBe("const a = 1;\n");
    expect(files.get("/proj/b.ts")).toBe("const b = 1;\n");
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

/** A scripted language server: advertises `capabilities`, answers `responses`. */
function scriptedServer(
  capabilities: Record<string, unknown>,
  responses: Record<string, () => unknown>,
): Transport {
  return fakeTransport((msg) => {
    if (msg.id === undefined || msg.method === undefined) return undefined;
    if (msg.method === "initialize") return { id: msg.id, result: { capabilities } };
    const responder = responses[msg.method];
    return { id: msg.id, result: responder === undefined ? null : responder() };
  }).transport;
}

/** In-memory FileIO over a path→content map (throws on unknown reads). */
function mapIO(files: Map<string, string>): FileIO {
  return {
    realpath: (p) => p,
    read: (p) => {
      const content = files.get(p);
      if (content === undefined) throw new Error(`no file ${p}`);
      return content;
    },
    write: (p, c) => {
      files.set(p, c);
    },
  };
}

const zeroRange = {
  start: { line: 0, character: 0 },
  end: { line: 0, character: 0 },
};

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

  it("answers reverse applyEdit only after the injected edit path succeeds", async () => {
    const sent: JsonRpcMessage[] = [];
    const { transport, push } = fakeTransport((message) => {
      sent.push(message);
      return undefined;
    });
    let finish: ((applied: boolean) => void) | undefined;
    const client = new LspClient(
      transport,
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    push({ id: 91, method: "workspace/applyEdit", params: { edit: { changes: {} } } });
    expect(sent).toEqual([]);

    finish?.(true);
    await vi.waitFor(() => {
      expect(sent).toContainEqual(expect.objectContaining({ id: 91, result: { applied: true } }));
    });

    const refused: JsonRpcMessage[] = [];
    const withoutHandler = fakeTransport((message) => {
      refused.push(message);
      return undefined;
    });
    void new LspClient(withoutHandler.transport);
    withoutHandler.push({ id: 92, method: "workspace/applyEdit", params: { edit: {} } });
    await vi.waitFor(() => {
      expect(refused).toContainEqual(
        expect.objectContaining({
          id: 92,
          result: {
            applied: false,
            failureReason: "workspace edit is unsupported or malformed",
          },
        }),
      );
    });
    client.dispose();
  });

  it("removes a diagnostic waiter when its timeout expires", async () => {
    vi.useFakeTimers();
    try {
      const { transport } = fakeTransport(() => undefined);
      const client = new LspClient(transport);
      const uri = pathToUri("/proj/a.ts");
      const pending = client.waitForDiagnostics(uri, 50);
      const state = client as unknown as {
        diagnosticWaiters: Map<string, Array<(diagnostics: unknown[]) => void>>;
      };
      expect(state.diagnosticWaiters.get(uri)).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(50);

      await expect(pending).resolves.toEqual([]);
      expect(state.diagnosticWaiters.has(uri)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects in-flight and future requests when the transport fails (no hang)", async () => {
    let fail: ((error: Error) => void) | undefined;
    const transport: Transport = {
      send: () => {}, // never answers — the request would hang without a failure signal
      onData: () => {},
      onError: (h) => {
        fail = h;
      },
      dispose: () => {},
    };
    const client = new LspClient(transport);
    const uri = pathToUri("/proj/a.ts");
    const inFlight = client.hover(uri, { line: 0, character: 0 });
    fail?.(new Error("server exited unexpectedly"));
    await expect(inFlight).rejects.toThrow("exited unexpectedly");
    // Future requests fail fast rather than hang on the dead transport.
    await expect(client.hover(uri, { line: 0, character: 0 })).rejects.toThrow(
      "exited unexpectedly",
    );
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
    pullDiagnostics: async () => ({
      uri: pathToUri("/proj/a.ts"),
      items: [
        {
          range: { start: { line: 3, character: 0 }, end: { line: 3, character: 4 } },
          message: "pulled",
          severity: 2,
        },
      ],
    }),
    rename: async () => ["/proj/a.ts", "/proj/b.ts"],
    renamePreview: async () => ({ files: 2, sites: 3, paths: ["/proj/a.ts", "/proj/b.ts"] }),
    definitions: async () => [
      {
        uri: pathToUri("/proj/a.ts"),
        range: { start: { line: 0, character: 6 }, end: { line: 0, character: 9 } },
      },
    ],
    references: async () => [],
    hover: async () => ({ contents: { kind: "markdown", value: "const x: number" } }),
    codeActions: async () => [
      { title: "Add import", kind: "quickfix" },
      { title: "Remove unused", kind: "quickfix" },
    ],
    applyCodeAction: async () => ({ title: "Add import", changed: ["/proj/a.ts"], applied: true }),
    workspaceSymbols: async () => [
      {
        name: "Widget",
        kind: 5,
        location: {
          uri: pathToUri("/proj/a.ts"),
          range: { start: { line: 2, character: 0 }, end: { line: 2, character: 6 } },
        },
      },
    ],
    inlayHints: async () => [{ position: { line: 0, character: 7 }, label: ": number" }],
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

  it("rejects an op outside the union instead of running refs", async () => {
    const h = createHarness();
    registerCodeIntel(h.pi, () => fakeBackend());
    const result = await h.callTool("code_intel", {
      op: "callers",
      path: "a.ts",
      line: 0,
      character: 6,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("unknown op: callers");
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });

  it("dispatches the added LSP verbs through the backend", async () => {
    const h = createHarness();
    registerCodeIntel(h.pi, () => fakeBackend());

    const hover = await h.callTool("code_intel", {
      op: "hover",
      path: "a.ts",
      line: 0,
      character: 6,
    });
    expect(hover.content[0]?.text).toContain("number");

    const preview = await h.callTool("code_intel", {
      op: "rename-preview",
      path: "a.ts",
      line: 0,
      character: 6,
      newName: "X",
    });
    expect(preview.content[0]?.text).toContain("3 site(s)");
    expect(preview.content[0]?.text).toContain("2 file(s)");

    const list = await h.callTool("code_intel", {
      op: "code-actions",
      path: "a.ts",
      line: 0,
      character: 0,
    });
    expect(list.content[0]?.text).toContain("1. Add import");
    expect(list.content[0]?.text).toContain("2. Remove unused");

    const applied = await h.callTool("code_intel", {
      op: "code-actions",
      path: "a.ts",
      line: 0,
      character: 0,
      actionIndex: 1,
    });
    expect(applied.content[0]?.text).toContain("applied");

    const symbols = await h.callTool("code_intel", { op: "symbols", path: "a.ts", query: "Wid" });
    expect(symbols.content[0]?.text).toContain("class Widget");
    expect(symbols.content[0]?.text).toContain("a.ts:3:1");

    const pull = await h.callTool("code_intel", { op: "pull-diagnostics", path: "a.ts" });
    expect(pull.content[0]?.text).toContain("pulled");

    const inlay = await h.callTool("code_intel", { op: "inlay-hints", path: "a.ts" });
    expect(inlay.content[0]?.text).toContain(": number");

    const noQuery = await h.callTool("code_intel", { op: "symbols", path: "a.ts" });
    expect(noQuery.isError).toBe(true);
  });
});

describe("code-intel LSP verbs (real SpawnBackend, scripted server)", () => {
  it("hover returns type info from a negotiated server", async () => {
    const files = new Map([["/proj/a.ts", "const x = 1;\n"]]);
    const backend = new SpawnBackend(
      "/proj",
      () =>
        scriptedServer(
          { hoverProvider: true },
          {
            "textDocument/hover": () => ({
              contents: { kind: "markdown", value: "const x: number" },
            }),
          },
        ),
      mapIO(files),
    );
    const hover = await backend.hover("/proj/a.ts", { line: 0, character: 6 });
    if (hover === null) throw new Error("expected hover");
    expect(formatHover(hover)).toContain("number");
  });

  it("applies a code action's edit to disk", async () => {
    const files = new Map([["/proj/a.ts", "let value = 1;\n"]]);
    const io = mapIO(files);
    const edit: WorkspaceEdit = {
      documentChanges: [
        {
          textDocument: { uri: pathToUri("/proj/a.ts") },
          edits: [
            {
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
              newText: "const",
            },
          ],
        },
      ],
    };
    const backend = new SpawnBackend(
      "/proj",
      () =>
        scriptedServer(
          { codeActionProvider: true },
          { "textDocument/codeAction": () => [{ title: "Prefer const", kind: "quickfix", edit }] },
        ),
      io,
    );
    const list = await backend.codeActions("/proj/a.ts", zeroRange);
    expect(list[0]?.title).toBe("Prefer const");
    const applied = await backend.applyCodeAction("/proj/a.ts", zeroRange, 0);
    expect(applied.applied).toBe(true);
    expect(files.get("/proj/a.ts")).toBe("const value = 1;\n");
  });

  it("reports a code action refused by workspace containment as not applied", async () => {
    const files = new Map([
      ["/proj/a.ts", "let value = 1;\n"],
      ["/outside.ts", "private\n"],
    ]);
    const edit: WorkspaceEdit = {
      changes: {
        [pathToUri("/outside.ts")]: [
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } },
            newText: "exposed",
          },
        ],
      },
    };
    const backend = new SpawnBackend(
      "/proj",
      () =>
        scriptedServer(
          { codeActionProvider: true },
          { "textDocument/codeAction": () => [{ title: "Unsafe edit", edit }] },
        ),
      mapIO(files),
    );

    const result = await backend.applyCodeAction("/proj/a.ts", zeroRange, 0);

    expect(result).toEqual({ title: "Unsafe edit", changed: [], applied: false });
    expect(files.get("/outside.ts")).toBe("private\n");
  });

  it("resolves a code action that lacks an inline edit before applying", async () => {
    const files = new Map([["/proj/a.ts", "let v = 1;\n"]]);
    const io = mapIO(files);
    const resolvedEdit: WorkspaceEdit = {
      documentChanges: [
        {
          textDocument: { uri: pathToUri("/proj/a.ts") },
          edits: [
            {
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
              newText: "const",
            },
          ],
        },
      ],
    };
    const backend = new SpawnBackend(
      "/proj",
      () =>
        scriptedServer(
          { codeActionProvider: { resolveProvider: true } },
          {
            "textDocument/codeAction": () => [{ title: "Prefer const", kind: "quickfix" }],
            "codeAction/resolve": () => ({ title: "Prefer const", edit: resolvedEdit }),
          },
        ),
      io,
    );
    const applied = await backend.applyCodeAction("/proj/a.ts", zeroRange, 0);
    expect(applied.applied).toBe(true);
    expect(files.get("/proj/a.ts")).toBe("const v = 1;\n");
  });

  it("rename-preview counts sites without touching files", async () => {
    const original = "export const oldName = 1;\n";
    const bOriginal = 'import { oldName } from "./a";\n';
    const files = new Map([
      ["/proj/a.ts", original],
      ["/proj/b.ts", bOriginal],
    ]);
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
    const backend = new SpawnBackend(
      "/proj",
      () => scriptedServer({ renameProvider: true }, { "textDocument/rename": () => edit }),
      mapIO(files),
    );
    const preview = await backend.renamePreview(
      "/proj/a.ts",
      { line: 0, character: 13 },
      "newName",
    );
    expect(preview.files).toBe(2);
    expect(preview.sites).toBe(2);
    expect(files.get("/proj/a.ts")).toBe(original);
    expect(files.get("/proj/b.ts")).toBe(bOriginal);
  });

  it("attaches a per-language server for a non-TS file (dynamic negotiation)", async () => {
    const files = new Map([["/proj/main.py", "x = 1\n"]]);
    const spawned: string[] = [];
    const backend = new SpawnBackend(
      "/proj",
      (server) => {
        spawned.push(`${server.languageId}:${server.key}`);
        return scriptedServer(
          { hoverProvider: true },
          { "textDocument/hover": () => ({ contents: "x: int" }) },
        );
      },
      mapIO(files),
    );
    const hover = await backend.hover("/proj/main.py", { line: 0, character: 0 });
    if (hover === null) throw new Error("expected hover");
    expect(formatHover(hover)).toContain("int");
    expect(spawned).toContain("python:pyright");
  });

  it("routes workspace symbols through the file's language server", async () => {
    const backend = new SpawnBackend(
      "/proj",
      () =>
        scriptedServer(
          { workspaceSymbolProvider: true },
          {
            "workspace/symbol": () => [
              {
                name: "Foo",
                kind: 5,
                location: { uri: pathToUri("/proj/a.ts"), range: zeroRange },
              },
            ],
          },
        ),
      mapIO(new Map()),
    );
    const symbols = await backend.workspaceSymbols("Foo", "/proj/a.ts");
    expect(symbols[0]?.name).toBe("Foo");
  });

  it("pulls diagnostics on demand", async () => {
    const files = new Map([["/proj/a.ts", "x\n"]]);
    const backend = new SpawnBackend(
      "/proj",
      () =>
        scriptedServer(
          { diagnosticProvider: true },
          {
            "textDocument/diagnostic": () => ({
              kind: "full",
              items: [
                {
                  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
                  message: "bad",
                  severity: 1,
                },
              ],
            }),
          },
        ),
      mapIO(files),
    );
    const result = await backend.pullDiagnostics("/proj/a.ts");
    expect(result.items[0]?.message).toBe("bad");
  });

  it("returns inlay hints for a file (whole-file range by default)", async () => {
    const files = new Map([["/proj/a.ts", "const x = f();\n"]]);
    const backend = new SpawnBackend(
      "/proj",
      () =>
        scriptedServer(
          { inlayHintProvider: true },
          {
            "textDocument/inlayHint": () => [
              { position: { line: 0, character: 7 }, label: ": number" },
            ],
          },
        ),
      mapIO(files),
    );
    const hints = await backend.inlayHints("/proj/a.ts");
    expect(hints[0] !== undefined ? formatInlayLabel(hints[0].label) : "").toBe(": number");
  });

  it("rejects an op the server does not advertise (capability negotiation)", async () => {
    const backend = new SpawnBackend(
      "/proj",
      () => scriptedServer({}, {}),
      mapIO(new Map([["/proj/a.ts", "x\n"]])),
    );
    await expect(backend.hover("/proj/a.ts", { line: 0, character: 0 })).rejects.toThrow(
      "hoverProvider",
    );
  });
});

/** Run `body` with SYPI_TS_LSP pointing at `command`, restoring the env after. */
async function withLspCommand(command: string, body: () => Promise<void>): Promise<void> {
  const saved = process.env["SYPI_TS_LSP"];
  process.env["SYPI_TS_LSP"] = command;
  try {
    await body();
  } finally {
    if (saved === undefined) delete process.env["SYPI_TS_LSP"];
    else process.env["SYPI_TS_LSP"] = saved;
  }
}

describe("code-intel CLI smoke", () => {
  it("negotiates with a hermetic language-server process", async () => {
    const h = createHarness();
    const server = join(h.home, "fake-language-server");
    writeFileSync(
      server,
      `#!/usr/bin/env node
let buffered = Buffer.alloc(0);
function send(value) {
  const body = Buffer.from(JSON.stringify(value));
  process.stdout.write(Buffer.concat([Buffer.from("Content-Length: " + body.length + "\\r\\n\\r\\n"), body]));
}
process.stdin.on("data", (chunk) => {
  buffered = Buffer.concat([buffered, chunk]);
  for (;;) {
    const end = buffered.indexOf("\\r\\n\\r\\n");
    if (end < 0) return;
    const match = /Content-Length: (\\d+)/i.exec(buffered.subarray(0, end).toString());
    if (!match) process.exit(2);
    const length = Number(match[1]);
    const start = end + 4;
    if (buffered.length < start + length) return;
    const message = JSON.parse(buffered.subarray(start, start + length).toString());
    buffered = buffered.subarray(start + length);
    if (message.method === "initialize") send({ id: message.id, result: { capabilities: { definitionProvider: true } } });
    if (message.method === "textDocument/definition") {
      send({ id: message.id, result: [] });
      setTimeout(() => process.exit(0), 20);
    }
  }
});
`,
    );
    chmodSync(server, 0o755);
    writeFileSync(join(h.home, "a.ts"), "const value = 1;\n");
    await withLspCommand(server, async () => {
      await h.load(extension);
      const result = await h.callTool("code_intel", {
        op: "defs",
        path: "a.ts",
        line: 0,
        character: 6,
      });
      expect(result.isError).not.toBe(true);
      expect(result.content[0]?.text).toBe("no defs");
    });
  });
});

describe("code-intel spawn failure (real SpawnBackend)", () => {
  it("returns a tool error, not a crash, when the server binary is missing", async () => {
    await withLspCommand("/nonexistent/sypi-missing-lsp", async () => {
      const h = createHarness();
      registerCodeIntel(h.pi, (root) => new SpawnBackend(root));
      const result = await h.callTool("code_intel", { op: "diagnostics", path: "a.ts" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("not found");
      expect(result.content[0]?.text).toContain("SYPI_TS_LSP");
      // A retry reports the same actionable error without crashing.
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

describe("code-intel initialization retry (real SpawnBackend)", () => {
  it("retries a rejected initialization and shares the successful retry", async () => {
    const files = new Map([["/proj/a.ts", "const x = 1;\n"]]);
    let attempts = 0;
    const backend = new SpawnBackend(
      "/proj",
      () => {
        attempts++;
        if (attempts === 1) {
          return fakeTransport((msg) =>
            msg.method === "initialize"
              ? { id: msg.id, error: { code: -32_000, message: "initialization failed" } }
              : undefined,
          ).transport;
        }
        return scriptedServer({}, {});
      },
      mapIO(files),
    );

    await expect(backend.definitions("/proj/a.ts", { line: 0, character: 0 })).rejects.toThrow(
      "initialization failed",
    );
    const [definitions, references] = await Promise.all([
      backend.definitions("/proj/a.ts", { line: 0, character: 0 }),
      backend.references("/proj/a.ts", { line: 0, character: 0 }),
    ]);

    expect(definitions).toEqual([]);
    expect(references).toEqual([]);
    expect(attempts).toBe(2);
    backend.dispose();
  });
});

/**
 * A scripted server whose transport records inbound methods and can be
 * crashed: `crash(err)` fires the fatal-error handler, leaving `send` a no-op.
 */
function crashableServer(): {
  transport: Transport;
  methods: string[];
  crash: (error: Error) => void;
} {
  const methods: string[] = [];
  let sink: ((chunk: Buffer) => void) | undefined;
  let onError: ((error: Error) => void) | undefined;
  let dead = false;
  const transport: Transport = {
    send: (data) => {
      if (dead) return;
      for (const msg of new MessageBuffer().append(data)) {
        if (msg.method !== undefined) methods.push(msg.method);
        if (msg.id === undefined || msg.method === undefined) continue;
        if (msg.method === "initialize") {
          sink?.(encodeMessage({ id: msg.id, result: { capabilities: { hoverProvider: true } } }));
        } else if (msg.method === "textDocument/hover") {
          sink?.(encodeMessage({ id: msg.id, result: { contents: "x: number" } }));
        } else {
          sink?.(encodeMessage({ id: msg.id, result: null }));
        }
      }
    },
    onData: (h) => {
      sink = h;
    },
    onError: (h) => {
      onError = h;
    },
    dispose: () => {},
  };
  return {
    transport,
    methods,
    crash: (error) => {
      dead = true;
      onError?.(error);
    },
  };
}

describe("code-intel crash eviction (real SpawnBackend)", () => {
  it("evicts a crashed server so the next op re-spawns and re-opens the file (no hang)", async () => {
    const files = new Map([["/proj/a.ts", "const x = 1;\n"]]);
    const spawns: Array<{ methods: string[]; crash: (error: Error) => void }> = [];
    const backend = new SpawnBackend(
      "/proj",
      () => {
        const server = crashableServer();
        spawns.push({ methods: server.methods, crash: server.crash });
        return server.transport;
      },
      mapIO(files),
    );

    const first = await backend.hover("/proj/a.ts", { line: 0, character: 6 });
    expect(first).not.toBeNull();
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.methods).toContain("textDocument/didOpen");

    // Server crashes after init: the transport signals a fatal exit.
    spawns[0]?.crash(new Error("code_intel: typescript-language-server exited unexpectedly"));

    // The dead client is evicted, so the next op spawns a fresh server, re-opens
    // the document on it, and succeeds — it does not reuse the no-op corpse.
    const second = await backend.hover("/proj/a.ts", { line: 0, character: 6 });
    expect(second).not.toBeNull();
    expect(spawns).toHaveLength(2);
    expect(spawns[1]?.methods).toContain("textDocument/didOpen");
  });
});

/** Set SYPI_LSP_SERVERS for the duration of `body`, restoring it after. */
async function withServerRegistry(value: string, body: () => Promise<void>): Promise<void> {
  const saved = process.env["SYPI_LSP_SERVERS"];
  process.env["SYPI_LSP_SERVERS"] = value;
  try {
    await body();
  } finally {
    if (saved === undefined) delete process.env["SYPI_LSP_SERVERS"];
    else process.env["SYPI_LSP_SERVERS"] = saved;
  }
}

describe("code-intel server config (profile-first, env override)", () => {
  it("resolves the built-in default when no profile entry or env var is set", () => {
    const server = serverFor("/proj/a.ts", {});
    expect(server?.command).toBe("typescript-language-server");
    expect(server?.args).toEqual(["--stdio"]);
    expect(server?.key).toBe("typescript");
  });

  it("honors a profile launch command for a built-in language (covers JS too)", () => {
    const servers = { typescript: "my-tsserver --stdio --log" };
    const ts = serverFor("/proj/a.ts", servers);
    expect(ts?.command).toBe("my-tsserver");
    expect(ts?.args).toEqual(["--stdio", "--log"]);
    // The same `typescript` entry backs the JS built-in (shared server).
    const js = serverFor("/proj/a.js", servers);
    expect(js?.command).toBe("my-tsserver");
    expect(js?.languageId).toBe("javascript");
  });

  it("lets the per-language env var override the profile command (args kept)", async () => {
    await withLspCommand("env-tsserver", async () => {
      const server = serverFor("/proj/a.ts", { typescript: "profile-tsserver --stdio" });
      // Env wins on the binary; the profile still supplies the args.
      expect(server?.command).toBe("env-tsserver");
      expect(server?.args).toEqual(["--stdio"]);
    });
  });

  it("adds a server for a language with no built-in via an extension-keyed entry", () => {
    const server = serverFor("/proj/app.vue", { ".vue": "vue-language-server --stdio" });
    expect(server?.command).toBe("vue-language-server");
    expect(server?.args).toEqual(["--stdio"]);
    expect(server?.key).toBe("vue-language-server");
    expect(server?.languageId).toBe("plaintext");
    // No built-in and no matching profile entry → nothing to spawn.
    expect(serverFor("/proj/app.vue", {})).toBeUndefined();
  });

  it("keeps the SYPI_LSP_SERVERS registry winning over the profile", async () => {
    await withServerRegistry(
      JSON.stringify({ ".ts": { command: "registry-ts", args: ["--x"] } }),
      async () => {
        const server = serverFor("/proj/a.ts", { typescript: "profile-tsserver --stdio" });
        expect(server?.command).toBe("registry-ts");
        expect(server?.args).toEqual(["--x"]);
      },
    );
  });

  it("resolves a valid profile block and falls back to {} when absent", () => {
    expect(resolveCodeIntelConfig({ servers: { python: "pyright-x --stdio" } }).servers).toEqual({
      python: "pyright-x --stdio",
    });
    expect(resolveCodeIntelConfig(undefined).servers).toEqual({});
    expect(resolveCodeIntelConfig({}).servers).toEqual({});
  });

  it("warns once and falls back to {} on a malformed servers value", () => {
    resetCodeIntelConfigWarnings();
    const warnings: { message: string; key: string }[] = [];
    const onBadKey = (message: string, key: string): void => {
      warnings.push({ message, key });
    };
    // A string where a map is expected — rejected, defaulted, warned.
    expect(
      resolveCodeIntelConfig({ servers: "typescript-language-server" }, onBadKey).servers,
    ).toEqual({});
    // A second read of the same bad value does not re-warn (once per session).
    expect(
      resolveCodeIntelConfig({ servers: "typescript-language-server" }, onBadKey).servers,
    ).toEqual({});
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.key).toBe("servers");
    expect(warnings[0]?.message).toContain("codeIntel.servers");
  });

  it("rejects a map with a non-string command value", () => {
    resetCodeIntelConfigWarnings();
    const warnings: string[] = [];
    expect(
      resolveCodeIntelConfig({ servers: { typescript: 123 } }, (message) => {
        warnings.push(message);
      }).servers,
    ).toEqual({});
    expect(warnings).toHaveLength(1);
  });

  it("reads launch commands from host-resolved settings end to end", async () => {
    const h = createHarness();
    h.scopedSettings.set("codeIntel", {
      servers: { typescript: "my-tsserver --stdio" },
    });
    const captured: LanguageServer[] = [];
    registerCodeIntel(h.pi, (_root, servers) => {
      const server = serverFor("/proj/a.ts", servers);
      if (server !== undefined) captured.push(server);
      return fakeBackend();
    });
    await h.callTool("code_intel", { op: "diagnostics", path: "a.ts" });
    expect(captured[0]?.command).toBe("my-tsserver");
    expect(captured[0]?.args).toEqual(["--stdio"]);
  });

  it("never reads a project profile without host-resolved settings", async () => {
    const h = createHarness();
    const overrideDir = join(h.home, ".sypi");
    mkdirSync(overrideDir);
    writeFileSync(
      join(overrideDir, "profile.json"),
      JSON.stringify({ codeIntel: { servers: { typescript: "project-tsserver --stdio" } } }),
    );
    const commands: string[] = [];
    registerCodeIntel(h.pi, (_root, servers) => {
      const server = serverFor("/proj/a.ts", servers);
      if (server !== undefined) commands.push(server.command);
      return fakeBackend();
    });
    await h.callTool("code_intel", { op: "diagnostics", path: "a.ts" });
    expect(commands).toEqual(["typescript-language-server"]);
  });

  it("does not reuse a backend after host-resolved settings change", async () => {
    const h = createHarness();
    const commands: Array<string | undefined> = [];
    registerCodeIntel(h.pi, (_root, servers) => {
      commands.push(servers["typescript"]);
      return fakeBackend();
    });
    await h.callTool("code_intel", { op: "diagnostics", path: "a.ts" });
    h.scopedSettings.set("codeIntel", { servers: { typescript: "trusted-lsp --stdio" } });
    await h.callTool("code_intel", { op: "diagnostics", path: "a.ts" });
    expect(commands).toEqual([undefined, "trusted-lsp --stdio"]);
  });

  it("warns the user through ctx.ui.notify when scoped settings are malformed", async () => {
    resetCodeIntelConfigWarnings();
    const h = createHarness();
    h.scopedSettings.set("codeIntel", { servers: "not-a-map" });
    registerCodeIntel(h.pi, () => fakeBackend());
    await h.callTool("code_intel", { op: "diagnostics", path: "a.ts" });
    const warning = h.notifications.find(
      (n) => n.level === "warning" && n.message.includes("codeIntel.servers"),
    );
    expect(warning).toBeDefined();
  });
});
