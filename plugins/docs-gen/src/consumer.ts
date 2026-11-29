import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { draftEntries, collect, type Entry } from "./api.ts";
import { argumentsOf, text, whole } from "./args.ts";
import { APPLY, COMMAND, MISSING } from "./declarations.ts";
import { DocsError, type Host } from "./host.ts";
import type { Panel } from "./session.ts";

type Json = PluginHostJson;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function failed(type: string, message: string, extra: Record<string, Json>): Json {
  return {
    type,
    ok: false,
    summary: clip(message, 500),
    error: clip(message, 300),
    advice: [],
    ...extra,
  };
}

/** The entries of a `docs_gen_apply` call, checked for shape. */
function entriesOf(value: Json | undefined): Entry[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50)
    throw new DocsError("entries must be a list of 1 to 50 symbols.");
  return value.map((item) => {
    const entry = argumentsOf(item, ["symbol", "line", "summary", "params", "returns"]);
    const symbol = text(entry, "symbol");
    const summary = text(entry, "summary");
    if (!symbol || !summary?.trim())
      throw new DocsError("Every entry needs a symbol and a summary.");
    const params = entry["params"];
    if (params !== undefined && !Array.isArray(params))
      throw new DocsError("params must be a list.");
    const line = whole(entry, "line", 1, 100_000_000);
    const returns = text(entry, "returns");
    return {
      symbol,
      summary,
      ...(line === undefined ? {} : { line }),
      ...(returns === undefined ? {} : { returns }),
      ...(params === undefined
        ? {}
        : {
            params: params.map((param) => {
              const one = argumentsOf(param, ["name", "description"]);
              const name = text(one, "name");
              const description = text(one, "description");
              if (!name || description === undefined)
                throw new DocsError("A param needs a name and a description.");
              return { name, description };
            }),
          }),
    };
  });
}

/** The tools and the /docs-gen command; the panel and its buttons are `Panel`'s. */
export class Consumer {
  constructor(
    private readonly host: Host,
    readonly panel: Panel,
    private readonly workspace: string,
  ) {}

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: Json,
  ): Promise<Json> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === COMMAND) {
      const said = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text ?? "";
      if (typeof said !== "string" || said.length > 2000)
        throw new Error("Use /docs-gen <subcommand>");
      return { status: clip(await this.panel.open(occurrenceId, scope, said), 256) };
    }
    if (handlerId === MISSING) return this.missing(occurrenceId, scope, input);
    if (handlerId === APPLY) return this.apply(occurrenceId, scope, input);
    throw new Error("Unknown handler");
  }

  private async missing(occurrenceId: string, scope: PluginHostScope, input: Json): Promise<Json> {
    const config = await this.host.settings(occurrenceId, scope);
    try {
      const args = argumentsOf(input, ["path", "limit"]);
      const limit = whole(args, "limit", 1, 1000);
      const found = collect(this.workspace, text(args, "path") ?? "", {
        ...config,
        maxSymbols: limit === undefined ? config.maxSymbols : Math.min(limit, config.maxSymbols),
      });
      const symbols = found.files.flatMap((file) =>
        file.missing.map((sym) => ({
          path: file.sample.label,
          line: sym.line,
          name: clip(sym.name, 200),
          kind: sym.kind,
          language: sym.language,
          signature: clip(sym.signature, 120),
        })),
      );
      const advice = found.notes.map((note) => clip(note, 300));
      if (found.truncated)
        advice.push(
          "The list is cut by the limits (settings maxFiles, maxSymbols, explainFiles); narrow the path to see the rest.",
        );
      return {
        type: "docs-gen",
        ok: true,
        summary: `${plural(found.total, "undocumented symbol")} in ${plural(found.files.length, "file")}.`,
        error: "",
        files: found.files.length,
        total: found.total,
        truncated: found.truncated,
        symbols,
        advice: advice.slice(0, 8),
      };
    } catch (error) {
      if (error instanceof DocsError)
        return failed("docs-gen", error.message, {
          files: 0,
          total: 0,
          truncated: false,
          symbols: [],
        });
      throw error;
    }
  }

  private async apply(occurrenceId: string, scope: PluginHostScope, input: Json): Promise<Json> {
    const config = await this.host.settings(occurrenceId, scope);
    const path = (input as { path?: unknown } | null)?.path;
    const blank = {
      path: typeof path === "string" ? clip(path, 400) : "",
      status: "none",
      applied: 0,
      unmatched: [],
    };
    try {
      const args = argumentsOf(input, ["path", "entries"]);
      const file = text(args, "path");
      if (!file) throw new DocsError("path is required.");
      const { draft, unmatched, applied } = draftEntries(
        this.workspace,
        file,
        entriesOf(args["entries"]),
        config,
      );
      const written = await this.host.write(occurrenceId, draft);
      const advice =
        unmatched.length === 0
          ? []
          : [`Not undocumented symbols of ${file}: ${unmatched.join(", ")}.`];
      return {
        type: "docs-gen",
        ok: written.status === "written",
        summary:
          written.status === "written"
            ? `${file}: ${plural(applied, "doc comment")} written.`
            : `${file}: the write was ${written.reason}; nothing was changed.`,
        error: written.status === "written" ? "" : clip(`The write was ${written.reason}.`, 300),
        path: clip(file, 400),
        status: written.status,
        applied: written.status === "written" ? applied : 0,
        unmatched: unmatched.map((name) => clip(name, 200)),
        advice: advice.map((note) => clip(note, 300)),
      };
    } catch (error) {
      if (error instanceof DocsError)
        return failed("docs-gen", error.message, { ...blank, status: "failed" });
      throw error;
    }
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    if (params.scope.profileId !== this.host.instance.profileId)
      throw new Error("Profile mismatch");
    return { status: await this.panel.action(params) };
  }
}
