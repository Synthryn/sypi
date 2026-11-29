import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { argumentsOf, text, whole } from "./args.ts";
import { check, loadResources, summaryOf, type Checked } from "./check.ts";
import { RULES, type Rule } from "./config.ts";
import { COMMAND, TOOL } from "./declarations.ts";
import { ProseError, type Host } from "./host.ts";
import { readSample } from "./sample.ts";
import type { Panel } from "./session.ts";

type Json = PluginHostJson;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

function failed(message: string): Json {
  return {
    type: "prose",
    ok: false,
    summary: clip(message, 500),
    error: clip(message, 300),
    source: "",
    words: 0,
    errors: 0,
    warnings: 0,
    notes: 0,
    truncated: false,
    findings: [],
    advice: [],
  };
}

function result(checked: Checked): Json {
  return {
    type: "prose",
    ok: true,
    summary: clip(summaryOf(checked), 500),
    error: "",
    source: clip(checked.label, 400),
    words: checked.words,
    errors: checked.counts.error,
    warnings: checked.counts.warning,
    notes: checked.counts.info,
    truncated: checked.truncated,
    findings: checked.findings.map((f) => ({
      rule: f.rule,
      severity: f.severity,
      line: f.line,
      column: f.column,
      text: clip(f.excerpt, 120),
      message: clip(f.message, 240),
      fix: f.edit === undefined ? "none" : f.edit.text === "" ? "remove" : "replace",
      suggestion: clip(f.edit?.text ?? "", 80),
    })),
    advice: checked.notes.slice(0, 8).map((note) => clip(note, 300)),
  };
}

/** The tool and the /prose command; the panel and its buttons are `Panel`'s. */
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
      if (typeof said !== "string" || said.length > 14_000) throw new Error("Use /prose <text>");
      return { status: clip(await this.panel.open(occurrenceId, scope, said), 256) };
    }
    if (handlerId === TOOL) return this.tool(occurrenceId, scope, input);
    throw new Error("Unknown handler");
  }

  private async tool(occurrenceId: string, scope: PluginHostScope, input: Json): Promise<Json> {
    const config = await this.host.settings(occurrenceId, scope);
    try {
      const args = argumentsOf(input, ["text", "path", "rules", "maxFindings"]);
      let body = text(args, "text");
      const path = text(args, "path");
      let label = "text";
      const notes: string[] = [];
      if (path !== undefined) {
        const file = readSample(this.workspace, path, config.sampleBytes);
        body = file.text;
        label = path;
        if (file.truncated)
          notes.push(
            `Only the first ${file.text.length} of ${file.size} bytes of ${path} were read.`,
          );
      }
      if (body === undefined)
        throw new ProseError("Give the text to check, or a path of a workspace file.");
      const asked = args["rules"];
      if (
        asked !== undefined &&
        (!Array.isArray(asked) || asked.some((rule) => !RULES.includes(rule as Rule)))
      )
        throw new ProseError(`rules must be a list of: ${RULES.join(", ")}.`);
      const only = asked as Rule[] | undefined;
      const limit = whole(args, "maxFindings", 1, 500);
      const checked = check(
        body,
        label,
        limit === undefined
          ? config
          : { ...config, maxFindings: Math.min(limit, config.maxFindings) },
        loadResources(this.workspace, config),
        only,
      );
      return result({ ...checked, notes: [...notes, ...checked.notes] });
    } catch (error) {
      if (error instanceof ProseError) return failed(error.message);
      throw error;
    }
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    if (params.scope.profileId !== this.host.instance.profileId)
      throw new Error("Profile mismatch");
    return { status: await this.panel.action(params) };
  }
}
