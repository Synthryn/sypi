import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { Backend, configuration, type Input } from "../src/backend.ts";
import { TSC_MISSING } from "../src/tsc-binary.ts";
import { DEFAULT_LIMITS } from "../src/limits.ts";

it("configured external stdio server responds, and cancellation kills a pending request process", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-cancel-")));
  const marker = join(workspace, "pending");
  writeFileSync(join(workspace, "main.rs"), "fn main() {}\n");
  const backend = new Backend({
    workspace,
    servers: {
      rust: {
        command: process.execPath,
        args: [fileURLToPath(new URL("./fixtures/server.mjs", import.meta.url)), marker],
      },
    },
  });
  try {
    const controller = new AbortController();
    expect(
      await backend.invoke("symbols", { language: "rust", query: "control" }, controller.signal),
    ).toMatchObject([{ name: "control" }]);
    const pending = backend
      .invoke("references", { language: "rust", file: "main.rs", position: 3 }, controller.signal)
      .catch((error: unknown) => error);
    // Poll: fs.watch can drop events under heavy host load; the marker file is the authority.
    let pids: number[] | undefined;
    while (!pids) {
      try {
        pids = JSON.parse(readFileSync(marker, "utf8")) as number[];
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    expect(pids).toHaveLength(2);
    expect(pids.every((pid) => pid > 0)).toBe(true);
    controller.abort();
    expect(await pending).toMatchObject({ message: "Cancelled; server terminated" });
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u);
    await expect(
      backend.invoke("symbols", { language: "rust", query: "control" }, controller.signal),
    ).rejects.toThrow("Cancelled");
  } finally {
    await backend.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("a request the server never answers is retired after requestTimeoutSeconds", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-timeout-")));
  writeFileSync(join(workspace, "main.rs"), "fn main() {}\n");
  const backend = new Backend({
    workspace,
    servers: {
      rust: {
        command: process.execPath,
        args: [
          fileURLToPath(new URL("./fixtures/server.mjs", import.meta.url)),
          join(workspace, "pending"),
        ],
      },
    },
  });
  try {
    const limits = { ...DEFAULT_LIMITS, requestTimeoutSeconds: 0.5 };
    expect(
      await backend.invoke(
        "symbols",
        { language: "rust", query: "control" },
        new AbortController().signal,
      ),
    ).toMatchObject([{ name: "control" }]);
    const armed = vi.spyOn(globalThis, "setTimeout");
    await expect(
      backend.invoke(
        "references",
        { language: "rust", file: "main.rs", position: 3 },
        new AbortController().signal,
        limits,
      ),
    ).rejects.toThrow("Cancelled; server terminated");
    expect(armed).toHaveBeenCalledWith(expect.any(Function), 500);
  } finally {
    vi.restoreAllMocks();
    await backend.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("accepts well-formed plugin settings and refuses malformed ones with the reason", () => {
  const servers = { rust: { command: "rls", args: ["--stdio"] } };
  expect(configuration({ workspace: "/w", servers })).toEqual({ workspace: "/w", servers });
  expect(configuration({ workspace: "/w" })).toEqual({ workspace: "/w" });
  expect(() => configuration(null)).toThrow("workspace folder");
  expect(() => configuration({ workspace: "" })).toThrow("workspace folder");
  expect(() => configuration({ workspace: "/w", servers: [] })).toThrow("servers must be");
  expect(() => configuration({ workspace: "/w", servers: { rust: { command: "x" } } })).toThrow(
    'server "rust"',
  );
});

it("answers a language server's own request that uses a string id, so initialize completes", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-ask-")));
  writeFileSync(join(workspace, "main.rs"), "fn main() {}\n");
  const backend = new Backend({
    workspace,
    servers: {
      rust: {
        command: process.execPath,
        args: [
          fileURLToPath(new URL("./fixtures/server.mjs", import.meta.url)),
          join(workspace, "unused"),
          "--ask-first",
        ],
      },
    },
  });
  try {
    expect(
      await backend.invoke(
        "symbols",
        { language: "rust", query: "control" },
        new AbortController().signal,
      ),
    ).toMatchObject([{ name: "control" }]);
  } finally {
    await backend.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});

const done = async (made: { backend: Backend; workspace: string }) => {
  await made.backend.dispose();
  rmSync(made.workspace, { recursive: true, force: true });
};

describe("TypeScript through the native compiler's language server", () => {
  const source = [
    'import { answer, unused } from "./lib";',
    "export const total: number = answer + 1;",
    "export const bad: string = total;",
    "",
  ].join("\n");
  const fixture = (tsconfig: boolean) => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-ts-")));
    writeFileSync(join(workspace, "main.ts"), source);
    writeFileSync(
      join(workspace, "lib.ts"),
      "export const answer = 42;\nexport const unused = 1;\n",
    );
    if (tsconfig)
      writeFileSync(
        join(workspace, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
      );
    const backend = new Backend({ workspace });
    const call = (method: string, input: Input) =>
      backend.invoke(method, input, new AbortController().signal);
    return { workspace, backend, call };
  };

  it.each([true, false])(
    "answers hover, definition, references and diagnostics (tsconfig: %s)",
    async (tsconfig) => {
      const made = fixture(tsconfig);
      try {
        const at = source.indexOf("answer +");
        expect(await made.call("hover", { file: "main.ts", position: at })).toMatchObject({
          contents: { value: expect.stringContaining("const answer: 42") },
        });
        expect(await made.call("definition", { file: "main.ts", position: at })).toMatchObject([
          {
            uri: pathToFileURL(join(made.workspace, "lib.ts")).href,
            range: { start: { line: 0, character: 13 } },
          },
        ]);
        const refs = (await made.call("references", { file: "main.ts", position: at })) as {
          uri: string;
        }[];
        expect(
          refs
            .map((ref) => ref.uri.split("/").at(-1))
            .toSorted((a, b) => (a ?? "").localeCompare(b ?? "")),
        ).toEqual(["lib.ts", "main.ts", "main.ts"]);
        const report = (await made.call("diagnostics", { file: "main.ts" })) as {
          items: { code: number; severity: number; range: { start: { line: number } } }[];
        };
        expect(report.items.find((item) => item.code === 2322)).toMatchObject({
          severity: 1,
          range: { start: { line: 2 } },
        });
      } finally {
        await done(made);
      }
    },
    60_000,
  );

  it("renames across files, searches symbols in the file's project and moves a file", async () => {
    const made = fixture(true);
    try {
      const edit = (await made.call("rename", {
        file: "lib.ts",
        position: 13,
        name: "reply",
      })) as { changes: Record<string, { newText: string }[]> };
      expect(
        Object.keys(edit.changes)
          .map((uri) => uri.split("/").at(-1))
          .toSorted((a, b) => (a ?? "").localeCompare(b ?? "")),
      ).toEqual(["lib.ts", "main.ts"]);
      const edits = Object.values(edit.changes).flat();
      expect(edits.length).toBeGreaterThan(0);
      expect(edits.every((e) => e.newText.includes("reply"))).toBe(true);
      expect(await made.call("symbols", { file: "main.ts", query: "total" })).toMatchObject([
        { name: "total" },
      ]);
      expect(await made.call("symbols", { query: "total" })).toMatchObject([{ name: "total" }]);
      const moved = JSON.stringify(
        await made.call("rename-file", { file: "lib.ts", to: "core.ts" }),
      );
      expect(moved).toContain("./core");
    } finally {
      await done(made);
    }
  }, 60_000);

  it("searches symbols across the folder's files without a tsconfig", async () => {
    const made = fixture(false);
    try {
      expect(await made.call("symbols", { query: "total" })).toMatchObject([{ name: "total" }]);
    } finally {
      await done(made);
    }
  }, 60_000);

  it.each([true, false])(
    "checks the whole workspace without naming a file (tsconfig: %s)",
    async (tsconfig) => {
      const made = fixture(tsconfig);
      try {
        writeFileSync(join(made.workspace, "other.ts"), "export const wrong: number = 'x';\n");
        const report = (await made.call("diagnostics", {})) as {
          items: { uri: string; items: { code: number; severity: number }[] }[];
        };
        const files = new Set(
          report.items
            .filter((part) => part.items.some((item) => item.code === 2322 && item.severity === 1))
            .map((part) => part.uri.split("/").at(-1)),
        );
        expect([...files].toSorted((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual([
          "main.ts",
          "other.ts",
        ]);
      } finally {
        await done(made);
      }
    },
    60_000,
  );

  it("organizes imports through a code action and refuses refactors plainly", async () => {
    const made = fixture(true);
    try {
      const actions = (await made.call("code-actions", { file: "main.ts", line: 1 })) as {
        title: string;
      }[];
      expect(actions.map((action) => action.title)).toContain("Organize Imports");
      expect(
        await made.call("code-actions", { file: "main.ts", line: 1, choose: "Organize Imports" }),
      ).toMatchObject({ title: "Organize Imports", edit: expect.anything() });
      await expect(made.call("ast-edit", { file: "main.ts", line: 2 })).rejects.toThrow(
        "not available with TypeScript 7",
      );
    } finally {
      await done(made);
    }
  }, 60_000);

  it("fails at once with the download instruction and starts nothing when there is no compiler", async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-notsc-")));
    writeFileSync(join(workspace, "main.ts"), source);
    const backend = new Backend({ workspace }, () => undefined);
    try {
      for (const method of ["hover", "diagnostics"])
        await expect(
          backend.invoke(method, { file: "main.ts", position: 0 }, new AbortController().signal),
        ).rejects.toThrow(TSC_MISSING);
    } finally {
      await backend.dispose();
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
