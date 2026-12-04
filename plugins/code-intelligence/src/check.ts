import { resolve } from "node:path";
import type { Backend, Input } from "./backend.ts";
import type { Limits } from "./limits.ts";
import { diagnosticsTable, findings, type Finding } from "./present.ts";
import { Workspace, type Obj } from "./shape.ts";

const keyOf = (found: Finding) => `${found.severity}|${found.text}`;

/**
 * Diagnostics for a set of edited files, as the table `code.diagnostics` draws. Each check keeps what it
 * saw per file, so `onlyNew` later reports only findings that were not there before (a message that
 * only moved to another line is not new). The memory lives in this process and ends with it.
 */
export class EditedFiles {
  private readonly seen = new Map<string, Map<string, number>>();

  async check(
    backend: Pick<Backend, "workspace" | "invoke">,
    input: Input & { files: string[] },
    signal: AbortSignal,
    limits: Limits,
    /** Whose memory to compare with; the tool and command share the unnamed one. */
    session = "",
  ): Promise<Obj> {
    const { files, ...rest } = input;
    if (files.length > limits.diagnosticsMaxFiles)
      throw new Error(
        `${String(files.length)} files exceeds diagnosticsMaxFiles (${String(limits.diagnosticsMaxFiles)}); check fewer files`,
      );
    const ws = new Workspace(backend.workspace);
    const out: Finding[] = [];
    for (const file of new Set(files)) {
      let raw: unknown;
      try {
        raw = await backend.invoke("diagnostics", { ...rest, file }, signal, limits);
      } catch (error) {
        throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        });
      }
      const here = findings(raw, ws, resolve(ws.root, file));
      const path = `${session}\0${ws.path(resolve(ws.root, file))}`;
      const before = this.seen.get(path) ?? new Map<string, number>();
      const now = new Map<string, number>();
      for (const found of here) {
        const key = keyOf(found);
        now.set(key, (now.get(key) ?? 0) + 1);
        const known = before.get(key) ?? 0;
        if (known > 0) before.set(key, known - 1);
        if (!input.onlyNew || known === 0) out.push(found);
      }
      this.seen.set(path, now);
    }
    const shown = input.severity === "error" ? out.filter((f) => f.severity === "error") : out;
    const table = diagnosticsTable(shown);
    return input.onlyNew
      ? {
          ...table,
          summary: shown.length === 0 ? "No new diagnostics" : `${String(table["summary"])} (new)`,
        }
      : table;
  }
}
