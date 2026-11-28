import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { argumentsOf, flag, list, text, valuesOf } from "./args.ts";
import type { Configuration } from "./config.ts";
import { SnippetError, type Host } from "./host.ts";
import { keep } from "./keep.ts";
import { matching, resolveRef } from "./ops.ts";
import type { Panel } from "./session.ts";
import { refOf, StoreError, type Snippet, type Store } from "./store.ts";
import { builtins, promptedOf, render } from "./vars.ts";

type Json = PluginHostJson;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
/** A result must fit one host frame, escapes included. */
const FRAME_BUDGET = 48_000;

/** The tools and the /snip command; the panel and its buttons are `Panel`'s. */
export class Consumer {
  constructor(
    private readonly host: Host,
    private readonly store: Store,
    readonly panel: Panel,
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: Json,
  ): Promise<Json> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === "snip" || handlerId === "snip-new") {
      const said = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text ?? "";
      if (typeof said !== "string" || said.length > 14_000) throw new Error("Use /snip [name]");
      const done =
        handlerId === "snip"
          ? await this.panel.open(occurrenceId, scope, said)
          : await this.panel.capture(occurrenceId, scope, said);
      return { status: clip(done, 256) };
    }
    const config = await this.host.settings(occurrenceId, scope);
    try {
      if (handlerId === "snippets.list") return this.listing(input, config);
      if (handlerId === "snippets.get") return this.get(input, config);
      if (handlerId === "snippets.save") return await this.save(occurrenceId, scope, input, config);
    } catch (error) {
      if (!(error instanceof SnippetError || error instanceof StoreError)) throw error;
      if (handlerId !== "snippets.save") throw error;
      return { status: "failed", summary: clip(error.message, 500), count: 0, notes: [] };
    }
    throw new Error("Unknown handler");
  }

  private listing(input: Json, config: Configuration): Json {
    const args = argumentsOf(input, ["query", "tag", "folder"]);
    const found = matching(
      this.store.all().snippets,
      { query: text(args, "query"), tag: text(args, "tag"), folder: text(args, "folder") },
      config.sort,
    );
    const shown = found.slice(0, config.listShown);
    return {
      type: "snippets",
      summary: `${found.length} snippet${found.length === 1 ? "" : "s"}`,
      count: found.length,
      truncated: found.length > shown.length,
      text: "",
      columns: ["Name", "Folder", "Tags", "Description"],
      rows: shown.map((snippet) => [
        clip(snippet.name, 60),
        clip(snippet.folder, 100),
        clip(snippet.tags.join(", "), 100),
        clip(snippet.description, 200),
      ]),
      meta: [],
      notes:
        found.length > shown.length
          ? [`${found.length - shown.length} more not shown; narrow with query, tag or folder.`]
          : [],
    };
  }

  private get(input: Json, config: Configuration): Json {
    const args = argumentsOf(input, ["name", "values"]);
    const found: Snippet = resolveRef(this.store.all().snippets, text(args, "name", true));
    const done = render(
      found.body,
      valuesOf(list(args, "values")),
      builtins(config, this.clock(), this.workspace),
    );
    const out: Record<string, Json> = {
      type: "snippet",
      summary: clip(
        `${refOf(found)}${done.missing.length > 0 ? `; still needs ${done.missing.join(", ")}` : ""}`,
        500,
      ),
      ref: refOf(found),
      folder: found.folder,
      tags: [...found.tags],
      description: found.description,
      variables: promptedOf(found.body).map((variable) => variable.name),
      missing: done.missing,
      truncated: false,
      text: done.text,
    };
    while (Buffer.byteLength(JSON.stringify(out)) > FRAME_BUDGET) {
      out["text"] = (out["text"] as string).slice(
        0,
        Math.floor((out["text"] as string).length / 2),
      );
      out["truncated"] = true;
    }
    return out;
  }

  private async save(
    occurrenceId: string,
    scope: PluginHostScope,
    input: Json,
    config: Configuration,
  ): Promise<Json> {
    const args = argumentsOf(input, [
      "name",
      "folder",
      "body",
      "tags",
      "description",
      "language",
      "overwrite",
    ]);
    const done = keep(this.store, config, {
      name: text(args, "name", true),
      folder: text(args, "folder"),
      body: text(args, "body", true),
      tags: list(args, "tags"),
      description: text(args, "description").replace(/\s+/gu, " ").trim(),
      language: text(args, "language"),
      overwrite: flag(args, "overwrite"),
    });
    await this.panel.refresh(occurrenceId, scope, config);
    return { status: "done", summary: clip(done.summary, 500), count: 1, notes: [] };
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    if (params.scope.profileId !== this.host.instance.profileId)
      throw new Error("Profile mismatch");
    return { status: await this.panel.action(params) };
  }
}
