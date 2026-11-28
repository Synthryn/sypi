import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { argumentsOf, text, whole } from "./args.ts";
import { RegexError, type Host } from "./host.ts";
import { analyze } from "./lab.ts";
import { explainResult, testResult } from "./results.ts";
import { readSample } from "./sample.ts";
import { COMMAND } from "./declarations.ts";
import type { Panel } from "./session.ts";

type Json = PluginHostJson;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

/** The tools and the /regex command; the panel and its buttons are `Panel`'s. */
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
      if (typeof said !== "string" || said.length > 14_000) throw new Error("Use /regex <pattern>");
      return { status: clip(await this.panel.open(occurrenceId, scope, said), 256) };
    }
    if (handlerId === "regex.explain") {
      const args = argumentsOf(input, ["pattern", "flags"]);
      return explainResult(text(args, "pattern") ?? "", text(args, "flags") ?? "");
    }
    if (handlerId === "regex.test") return this.test(occurrenceId, scope, input);
    throw new Error("Unknown handler");
  }

  private async test(occurrenceId: string, scope: PluginHostScope, input: Json): Promise<Json> {
    const config = await this.host.settings(occurrenceId, scope);
    const args = argumentsOf(input, [
      "pattern",
      "flags",
      "text",
      "path",
      "replacement",
      "maxMatches",
    ]);
    const notes: string[] = [];
    let sample = text(args, "text");
    const path = text(args, "path");
    const flags = text(args, "flags") ?? "";
    const failed = (message: string): Json =>
      testResult(
        {
          error: message,
          timedOut: false,
          flags,
          addedGlobal: false,
          elapsedMs: 0,
          matches: [],
          truncated: false,
          replaced: undefined,
          parsed: { tokens: [], captures: [] },
          risk: [],
        },
        false,
        "",
        [],
      );
    if (path !== undefined) {
      try {
        const file = readSample(this.workspace, path, config.sampleBytes);
        sample = file.text;
        if (file.truncated)
          notes.push(
            `Only the first ${file.text.length} of ${file.size} bytes of ${path} were read.`,
          );
      } catch (error) {
        if (error instanceof RegexError) return failed(error.message);
        throw error;
      }
    }
    if (sample === undefined)
      return failed("Give the text to test, or a path of a workspace file.");
    const replacement = text(args, "replacement");
    const analysis = await analyze({
      pattern: text(args, "pattern") ?? "",
      flags,
      text: sample,
      replacement,
      maxMatches: Math.min(
        whole(args, "maxMatches", 1, 200) ?? config.maxMatches,
        config.maxMatches,
      ),
      timeoutMs: config.timeoutMs,
      forceGlobal: false,
    });
    return testResult(analysis, replacement !== undefined, sample, notes);
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    if (params.scope.profileId !== this.host.instance.profileId)
      throw new Error("Profile mismatch");
    return { status: await this.panel.action(params) };
  }
}
