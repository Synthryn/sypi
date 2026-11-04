import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Backend } from "../src/backend.ts";

interface WorkspaceEdit {
  documentChanges: { textDocument: { uri: string; version: number | null } }[];
}
const version = (edit: WorkspaceEdit) => edit.documentChanges[0]?.textDocument.version;
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).toReversed()) undo();
});

describe("external language server edits are bound to the document versions they were computed for", () => {
  const setup = () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-session-")));
    const control = join(workspace, ".control");
    mkdirSync(control);
    const main = join(workspace, "main.rs");
    const other = join(workspace, "other.rs");
    writeFileSync(main, "fn main() {}\n");
    writeFileSync(other, "fn helper() {}\n");
    const plan = (value: { lag: number; other?: string }) =>
      writeFileSync(join(control, "plan.json"), JSON.stringify(value));
    plan({ lag: 0, other: pathToFileURL(other).href });
    const backend = new Backend({
      workspace,
      servers: {
        rust: {
          command: process.execPath,
          args: [fileURLToPath(new URL("./fixtures/rename-server.mjs", import.meta.url)), control],
        },
      },
    });
    cleanup.push(() => rmSync(workspace, { recursive: true, force: true }));
    const rename = () =>
      backend.invoke(
        "rename",
        { language: "rust", file: "main.rs", position: 3, name: "renamed" },
        new AbortController().signal,
      ) as Promise<WorkspaceEdit>;
    const received = async () => {
      const marker = join(control, "received.json");
      while (!existsSync(marker)) await new Promise((resolve) => setTimeout(resolve, 10));
      return JSON.parse(readFileSync(marker, "utf8")) as { pid: number; version: number };
    };
    return {
      backend,
      main,
      other,
      plan,
      rename,
      received,
      release: () => writeFileSync(join(control, "release"), ""),
      forget: () => rmSync(join(control, "received.json"), { force: true }),
    };
  };

  it("sends increasing versions only when saved content changed and accepts matching answers", async () => {
    const fixture = setup();
    fixture.release();
    try {
      const first = await fixture.rename();
      const repeated = await fixture.rename();
      writeFileSync(fixture.main, "fn main() { let changed = 1; }\n");
      const changed = await fixture.rename();
      expect(version(repeated)).toBe(version(first));
      expect(version(changed)).toBeGreaterThan(version(first) as number);
      // The unversioned cross-file entry was left alone on disk, so it is not stale.
      expect(changed.documentChanges).toHaveLength(2);
    } finally {
      await fixture.backend.dispose();
    }
  });

  it("discards an answer computed for an older document version and keeps the server", async () => {
    const fixture = setup();
    fixture.release();
    try {
      fixture.plan({ lag: 1 });
      await expect(fixture.rename()).rejects.toThrow(/Stale: main\.rs edit is for version 0/u);
      const pid = (await fixture.received()).pid;
      fixture.plan({ lag: 0 });
      fixture.forget();
      await fixture.rename();
      expect((await fixture.received()).pid).toBe(pid);
    } finally {
      await fixture.backend.dispose();
    }
  });

  it.each(["main", "other"] as const)(
    "discards a cross-file edit when %s.rs is saved while the request is in flight",
    async (changed) => {
      const fixture = setup();
      try {
        const pending = fixture.rename().catch((error: unknown) => error);
        const first = await fixture.received();
        writeFileSync(fixture[changed], "fn rewritten_after_request_started() {}\n");
        fixture.release();
        expect(await pending).toMatchObject({
          message: expect.stringMatching(new RegExp(`^Stale: ${changed}\\.rs changed`, "u")),
        });
        fixture.forget();
        const retried = await fixture.rename();
        expect(retried.documentChanges.length).toBeGreaterThan(0);
        expect((await fixture.received()).pid).toBe(first.pid);
      } finally {
        await fixture.backend.dispose();
      }
    },
  );
});

describe("bundled TypeScript proposals", () => {
  it("are refused when the service analysed older text than is now saved", async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-proposal-")));
    const main = join(workspace, "main.ts");
    const text = "export const answer: number = 42;\nexport const result = answer + 1;\n";
    writeFileSync(main, text);
    writeFileSync(
      join(workspace, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
    );
    const backend = new Backend(
      { workspace },
      fileURLToPath(new URL("../dist/server.js", import.meta.url)),
    );
    const rename = () =>
      backend.invoke(
        "rename",
        { file: "main.ts", position: text.indexOf("answer"), name: "renamed" },
        new AbortController().signal,
      ) as Promise<Record<string, unknown>[]>;
    try {
      const proposals = await rename();
      expect(proposals).toHaveLength(2);
      expect(proposals.every((edit) => edit["oldText"] === "answer" && !("revision" in edit))).toBe(
        true,
      );
      // Same size and mtime: the service keeps its cached analysis of the previous text.
      const { atime, mtime } = statSync(main);
      writeFileSync(main, text.replaceAll("answer", "answeX"));
      utimesSync(main, atime, mtime);
      await expect(rename()).rejects.toThrow(/Stale: main\.ts changed after it was analysed/u);
    } finally {
      await backend.dispose();
    }
  }, 60_000);
});
