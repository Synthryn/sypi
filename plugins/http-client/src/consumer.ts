import {
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clip,
  plural,
} from "@synthryn/sypi/sdk/host";
import { argumentsOf, draftOf, flag, overrides, text, type Args } from "./args.ts";
import { NAME, type Configuration } from "./config.ts";
import { size, span } from "./format.ts";
import { HttpError, type Host } from "./host.ts";
import { parseAny } from "./imports.ts";
import { changeEnv, deleteRequest, importInto, saveRequest } from "./ops.ts";
import { compare, lastLine, listing } from "./result.ts";
import type { Runner } from "./runner.ts";
import { readImportFile, type Panel } from "./session.ts";
import { adhocKey, savedKey, StoreError, type Run, type Store } from "./store.ts";
import { expand } from "./vars.ts";

type Json = PluginHostJson;
const REQUEST = ["url", "headers", "body", "json", "collection", "vars"];

export class Consumer {
  constructor(
    private readonly host: Host,
    private readonly store: Store,
    private readonly runner: Runner,
    readonly panel: Panel,
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  private collectionOf(args: Args, config: Configuration): string {
    const given = text(args, "collection");
    if (given === "") return config.defaultCollection;
    if (!NAME.test(given)) throw new HttpError(`Collection name “${given}” is not allowed.`);
    return given;
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: Json,
  ): Promise<Json> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === "http")
      return this.command(
        occurrenceId,
        scope,
        (input as { arguments?: { text?: string } } | null)?.arguments?.text ?? "",
      );
    const config = await this.host.settings(occurrenceId, scope);
    switch (handlerId) {
      case "http.run.preview": {
        const args = input as Record<string, Json>;
        const name = text(args, "name", true);
        const collection = this.collectionOf(args, config);
        const saved = this.store.collection(collection).requests[name];
        if (saved === undefined) return null;
        const { env, values } = this.store.variables(collection, text(args, "env") || undefined);
        // The send takes a secret from its store only, so its reference is shown as written.
        const known = Object.fromEntries(
          Object.entries({ ...values, ...overrides(args) }).filter(
            ([key]) => !key.startsWith("secret."),
          ),
        );
        const headers = Object.keys(saved.headers);
        const parts = [
          ...(headers.length === 0 ? [] : [`headers ${headers.join(", ")}`]),
          ...(saved.body === "" ? [] : [`a body of ${saved.body.length} characters`]),
        ];
        const extra = parts.length === 0 ? "" : ` with ${parts.join(" and ")}`;
        return `Sends ${saved.method} ${expand(saved.url, known, new Set())}${extra} (saved request ${name} in ${collection}, ${env === "" ? "no environment" : `environment ${env}`}).`;
      }
      case "http.request":
      case "http.get":
      case "http.run":
        return this.send(occurrenceId, scope, config, handlerId, input);
      case "http.saved.list": {
        const args = argumentsOf(input, ["collection"]);
        const name = this.collectionOf(args, config);
        return listing(
          name,
          this.store.collection(name),
          (request) => this.store.runs(savedKey(name, request)).at(-1),
          config,
          this.clock(),
        );
      }
      case "http.history":
        return this.history(input, config);
      default:
        return this.manage(occurrenceId, scope, config, handlerId, input);
    }
  }

  private async send(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    tool: string,
    input: Json,
  ): Promise<Json> {
    const args = argumentsOf(
      input,
      tool === "http.get"
        ? ["url", "headers", "collection", "env", "vars"]
        : tool === "http.run"
          ? ["name", "collection", "env", "vars"]
          : ["method", ...REQUEST, "env"],
    );
    const collection = this.collectionOf(args, config);
    const vars = overrides(args);
    const env = text(args, "env") || undefined;
    const call =
      tool === "http.run"
        ? (() => {
            const name = text(args, "name", true);
            const saved = this.store.collection(collection).requests[name];
            if (saved === undefined)
              throw new HttpError(
                `No saved request “${name}” in ${collection}. Use http.saved.list.`,
              );
            return {
              collection,
              draft: {
                method: saved.method,
                url: saved.url,
                headers: saved.headers,
                body: saved.body,
              },
              key: savedKey(collection, name),
              label: name,
              env,
              vars,
            };
          })()
        : (() => {
            const draft = draftOf(args, tool === "http.get" ? "GET" : text(args, "method", true));
            return {
              collection,
              draft,
              key: adhocKey(draft.method.toUpperCase(), draft.url),
              label: draft.url,
              env,
              vars,
            };
          })();
    const done = await this.runner.perform(occurrenceId, config, call);
    this.panel.show(this.panel.session(scope, config), done.last);
    await this.panel.refresh(occurrenceId, scope, config);
    return done.result;
  }

  private history(input: Json, config: Configuration): Json {
    const args = argumentsOf(input, ["collection", "name", "request", "run", "against"]);
    const collection = this.collectionOf(args, config);
    const name = text(args, "name");
    const request = text(args, "request");
    if (name === "" && request === "") {
      const rows = this.store
        .keys()
        .toReversed()
        .slice(0, config.requestsShown)
        .map((key) => [
          clip(key.replace(/^(?:saved|call):/u, ""), 120),
          String(this.store.runs(key).length),
          lastLine(this.store.runs(key).at(-1), this.clock()),
        ]);
      return {
        type: "http-history",
        summary: `${plural(rows.length, "request")} with runs`,
        count: rows.length,
        truncated: false,
        text: "",
        columns: ["Request", "Runs", "Last run"],
        rows,
        meta: [],
        notes: [],
      };
    }
    const spaced = request.indexOf(" ");
    const key =
      name !== ""
        ? savedKey(collection, name)
        : adhocKey(request.slice(0, spaced).toUpperCase(), request.slice(spaced + 1));
    const runs = this.store.runs(key);
    const latest = runs.at(-1);
    if (latest === undefined) throw new HttpError(`No runs recorded for ${name || request}.`);
    const number = (value: Json | undefined): Run | undefined => {
      if (value === undefined) return undefined;
      const found = runs.find((run) => run.n === value);
      if (found === undefined)
        throw new HttpError(
          `No run #${JSON.stringify(value)} of ${name || request}; runs are ${runs.map((run) => `#${run.n}`).join(", ")}.`,
        );
      return found;
    };
    const newer = number(args["run"]) ?? latest;
    const older = number(args["against"]) ?? runs[runs.indexOf(newer) - 1];
    const diff = older === undefined ? undefined : compare(older, newer);
    return {
      type: "http-history",
      summary: `${name || request}: ${plural(runs.length, "run")}${diff ? `; #${older?.n} → #${newer.n}: ${diff.summary}` : ""}`,
      count: runs.length,
      truncated: runs.length > config.historyShown,
      text: diff?.body.patch ?? "",
      columns: ["Run", "Status", "Time", "Size", "When", "Environment"],
      rows: runs
        .slice(-config.historyShown)
        .toReversed()
        .map((run) => [
          `#${run.n}`,
          String(run.status),
          span(run.ms),
          size(run.size),
          lastLine(run, this.clock()).split(" · ").at(-1) as string,
          run.env,
        ]),
      meta:
        diff?.headers.slice(0, 12).map((header) => ({
          key: clip(header, 60),
          value: clip(
            `${older?.headers[header] ?? "(absent)"} → ${newer.headers[header] ?? "(absent)"}`,
            300,
          ),
        })) ?? [],
      notes: diff?.body.cut ? ["Only the first 400 lines of each body were compared."] : [],
    };
  }

  /** The tools that change saved state; a refusal is reported in the result, not as a failed call. */
  private async manage(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    tool: string,
    input: Json,
  ): Promise<Json> {
    try {
      let summary: string;
      let notes: string[] = [];
      let count = 1;
      if (tool === "http.saved.save") {
        const args = argumentsOf(input, [
          "collection",
          "name",
          "method",
          "url",
          "headers",
          "body",
          "json",
          "description",
        ]);
        const draft = draftOf(args, text(args, "method") || "GET");
        if (draft.json !== undefined) JSON.parse(draft.json);
        if (draft.json !== undefined && draft.body !== "")
          throw new HttpError("Give body or json, not both.");
        summary = saveRequest(this.store, this.collectionOf(args, config), {
          name: text(args, "name", true),
          method: draft.method.toUpperCase(),
          url: draft.url,
          headers: draft.headers,
          body: draft.json ?? draft.body,
          description: text(args, "description"),
        });
      } else if (tool === "http.saved.delete") {
        const args = argumentsOf(input, ["collection", "name"]);
        const collection = this.collectionOf(args, config);
        summary = deleteRequest(this.store, collection, text(args, "name", true));
        this.store.forget(savedKey(collection, text(args, "name", true)));
      } else if (tool === "http.env.set") {
        const args = argumentsOf(input, [
          "collection",
          "env",
          "name",
          "value",
          "remove",
          "activate",
          "delete",
        ]);
        summary = changeEnv(this.store, this.collectionOf(args, config), {
          env: text(args, "env", true),
          name: text(args, "name") || undefined,
          value: args["value"] === undefined ? undefined : text(args, "value"),
          remove: flag(args, "remove"),
          activate: flag(args, "activate"),
          deleteEnv: flag(args, "delete"),
        });
      } else if (tool === "http.import") {
        const args = argumentsOf(input, ["collection", "text", "path", "format", "overwrite"]);
        const source =
          text(args, "path") === ""
            ? text(args, "text", true)
            : readImportFile(this.workspace, text(args, "path"));
        const format = text(args, "format") || "auto";
        if (!["auto", "http", "curl"].includes(format))
          throw new HttpError("format is auto, http or curl.");
        const done = importInto(
          this.store,
          this.collectionOf(args, config),
          parseAny(source, format as "auto"),
          flag(args, "overwrite"),
        );
        count = done.names.length;
        summary = `Imported ${plural(count, "request")}: ${done.names.slice(0, 8).join(", ")}${count > 8 ? ", …" : ""}.`;
        notes = done.notes;
      } else throw new Error("Unknown handler");
      await this.panel.refresh(occurrenceId, scope, config);
      return {
        status: "done",
        summary: clip(summary, 500),
        count,
        notes: notes.map((note) => clip(note, 300)),
      };
    } catch (error) {
      if (!(
        error instanceof HttpError ||
        error instanceof StoreError ||
        error instanceof SyntaxError
      ))
        throw error;
      return { status: "failed", summary: clip(error.message, 500), count: 0, notes: [] };
    }
  }

  private command(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<Json> {
    if (typeof argument !== "string" || argument.length > 64)
      throw new Error("Use /http or /http <collection>");
    return this.panel
      .open(occurrenceId, scope, argument)
      .then((status) => ({ status: clip(status, 256) }));
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    if (params.scope.profileId !== this.host.instance.profileId)
      throw new Error("Profile mismatch");
    return { status: await this.panel.action(params) };
  }
}
