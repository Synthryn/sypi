import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { SOURCES, type Source } from "./config.ts";
import { DocsError, type Host } from "./host.ts";
import type { Library } from "./library.ts";
import { ECOSYSTEMS, type Ecosystem } from "./manifests.ts";
import {
  ambiguous,
  dependencyList,
  outline,
  resolved,
  searchResult,
  sectionResult,
} from "./results.ts";
import { pick, search } from "./sections.ts";
import type { Panel } from "./session.ts";

type Json = PluginHostJson;
type Args = { readonly [key: string]: Json };

/** The arguments of a call, checked to be an object that names only `allowed` keys. */
function argumentsOf(input: Json, allowed: readonly string[]): Args {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !allowed.includes(key))
  )
    throw new DocsError("Invalid input");
  return input as Args;
}
function text(args: Args, key: string, required = false): string {
  const value = args[key];
  if (value === undefined) {
    if (required) throw new DocsError(`${key} is required.`);
    return "";
  }
  if (typeof value !== "string" || value.includes("\0") || (required && value.trim() === ""))
    throw new DocsError(`${key} must be text.`);
  return value.trim();
}
function oneOf<T extends string>(args: Args, key: string, allowed: readonly T[]): T | undefined {
  const value = text(args, key);
  if (value === "") return undefined;
  const found = allowed.find((item) => item === value);
  if (found === undefined) throw new DocsError(`${key} must be ${allowed.join(", ")}.`);
  return found;
}

/** The three tools and the /docs command; the panel and its buttons are `Panel`'s. */
export class Consumer {
  constructor(
    private readonly host: Host,
    private readonly library: Library,
    readonly panel: Panel,
  ) {}

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: Json,
  ): Promise<Json> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === "docs")
      return this.panel.command(
        occurrenceId,
        scope,
        (input as { arguments?: { text?: string } } | null)?.arguments?.text ?? "",
      );
    const config = await this.host.settings(occurrenceId, scope);
    const ecosystems: readonly Ecosystem[] = ECOSYSTEMS;
    const sources: readonly Source[] = SOURCES;
    if (handlerId === "docs.resolve") {
      const args = argumentsOf(input, ["package", "ecosystem"]);
      const name = text(args, "package");
      const ecosystem = oneOf(args, "ecosystem", ecosystems);
      if (name === "") {
        const deps = this.library.dependencies(config);
        return dependencyList(
          deps.slice(0, config.depsShown).map((dep) => this.library.describe(dep)),
          deps.length,
          config,
        );
      }
      return resolved(this.library.find(config, name, ecosystem), undefined);
    }
    const args = argumentsOf(
      input,
      handlerId === "docs.search"
        ? ["package", "query", "ecosystem", "source", "refresh"]
        : ["package", "section", "from", "ecosystem", "source", "refresh"],
    );
    const loaded = await this.library.load(occurrenceId, config, {
      name: text(args, "package", true),
      ecosystem: oneOf(args, "ecosystem", ecosystems),
      source: oneOf(args, "source", sources),
      refresh: args["refresh"] === true,
    });
    if (handlerId === "docs.search")
      return searchResult(
        loaded,
        text(args, "query", true),
        search(loaded.sections, text(args, "query", true), config.snippetChars),
        config.searchResults,
      );
    const name = text(args, "section");
    if (name === "") return outline(loaded, config);
    const found = pick(loaded.sections, name);
    if ("candidates" in found) throw new DocsError(ambiguous(name, found.candidates));
    const from = args["from"];
    if (from !== undefined && (typeof from !== "number" || !Number.isSafeInteger(from) || from < 0))
      throw new DocsError("from must be a whole number of characters.");
    return sectionResult(loaded, found.found, from ?? 0, config);
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    return { status: await this.panel.action(params) };
  }
}
