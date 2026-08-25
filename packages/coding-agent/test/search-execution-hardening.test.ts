import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

interface SpawnResponse {
  readonly stdout: Buffer;
  readonly stderr?: Buffer;
  readonly code?: number;
}

let response: SpawnResponse = { stdout: Buffer.alloc(0) };
const spawnMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => unknown>());
const ensureToolMock = vi.hoisted(() => vi.fn<() => Promise<string>>(async () => "/fake/search"));

vi.mock("node:child_process", () => ({ spawn: spawnMock }));
vi.mock("../src/utils/tools-manager.ts", () => ({
  ensureTool: ensureToolMock,
  getToolPath: (): string | null => null,
  getVendoredBinDir: (): string => "",
}));

function queueChild(responseForCall: SpawnResponse): void {
  spawnMock.mockImplementation(() => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      killed: boolean;
      kill: () => void;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => {
      if (child.killed) return;
      child.killed = true;
      queueMicrotask(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit("close", responseForCall.code ?? 0);
      });
    };
    queueMicrotask(() => {
      child.stdout.end(responseForCall.stdout);
      child.stderr.end(responseForCall.stderr);
      child.emit("close", responseForCall.code ?? 0);
    });
    return child;
  });
}

afterEach(() => {
  spawnMock.mockReset();
  ensureToolMock.mockClear();
  delete process.env.RIPGREP_CONFIG_PATH;
  delete process.env.FD_OPTIONS;
  delete process.env.FDFIND_CONFIG_FILE;
});

describe("search process hardening", () => {
  it("runs grep without shell parsing or ambient ripgrep configuration", async () => {
    response = {
      stdout: Buffer.from(
        '{"type":"match","data":{"path":{"text":"source.ts"},"line_number":1,"lines":{"text":"needle\\n"}}}\n',
      ),
    };
    queueChild(response);
    process.env.RIPGREP_CONFIG_PATH = "/tmp/untrusted-ripgreprc";
    const { createGrepToolDefinition } = await import("../src/core/tools/grep.ts");
    const definition = createGrepToolDefinition("/workspace", {
      operations: { isDirectory: () => true, readFile: () => "" },
    });
    const context = {} as Parameters<typeof definition.execute>[4];

    const result = await definition.execute(
      "call",
      { pattern: "; not a shell command" },
      undefined,
      undefined,
      context,
    );

    const content = result.content[0];
    if (content?.type !== "text") throw new Error("expected text content");
    expect(content.text).toContain("source.ts:1: needle");
    expect(spawnMock).toHaveBeenCalledWith(
      "/fake/search",
      expect.arrayContaining(["--no-config", "--", "; not a shell command", "/workspace"]),
      expect.objectContaining({
        env: expect.not.objectContaining({ RIPGREP_CONFIG_PATH: expect.anything() }),
        shell: false,
      }),
    );
  });

  it("rejects malformed ripgrep records instead of returning a partial result", async () => {
    response = { stdout: Buffer.from("not json\n") };
    queueChild(response);
    const { createGrepToolDefinition } = await import("../src/core/tools/grep.ts");
    const definition = createGrepToolDefinition("/workspace", {
      operations: { isDirectory: () => true, readFile: () => "" },
    });
    const context = {} as Parameters<typeof definition.execute>[4];

    await expect(
      definition.execute("call", { pattern: "needle" }, undefined, undefined, context),
    ).rejects.toThrow("ripgrep produced malformed JSON output");
  });

  it("rejects ripgrep output beyond its complete-result cap", async () => {
    response = { stdout: Buffer.alloc(50 * 1024 * 4 + 1, 120) };
    queueChild(response);
    const { createGrepToolDefinition } = await import("../src/core/tools/grep.ts");
    const definition = createGrepToolDefinition("/workspace", {
      operations: { isDirectory: () => true, readFile: () => "" },
    });
    const context = {} as Parameters<typeof definition.execute>[4];

    await expect(
      definition.execute("call", { pattern: "needle" }, undefined, undefined, context),
    ).rejects.toThrow("search cap");
  });

  it("uses NUL-delimited fd output and ignores ambient fd configuration", async () => {
    response = { stdout: Buffer.from("/workspace/first file.ts\0/workspace/second.ts\0") };
    queueChild(response);
    process.env.FD_OPTIONS = "--exec=unexpected";
    const { createFindToolDefinition } = await import("../src/core/tools/find.ts");
    const definition = createFindToolDefinition("/workspace");
    const context = {} as Parameters<typeof definition.execute>[4];

    const result = await definition.execute(
      "call",
      { pattern: "*.ts" },
      undefined,
      undefined,
      context,
    );

    const content = result.content[0];
    if (content?.type !== "text") throw new Error("expected text content");
    expect(content.text).toBe("first file.ts\nsecond.ts");
    expect(spawnMock).toHaveBeenCalledWith(
      "/fake/search",
      expect.arrayContaining(["--print0", "--", "*.ts", "/workspace"]),
      expect.objectContaining({
        env: expect.not.objectContaining({ FD_OPTIONS: expect.anything() }),
        shell: false,
      }),
    );
  });
});
