import type { PluginTransformInput } from "sypi/sdk/hooks";
import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { RenderProblem } from "./engines.ts";
import { KINDS, render, type Kind } from "./render.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal before anything was drawn. */
export class Refusal extends Error {}

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };

/** What the model is told on each request while `guidance` is on. */
export const GUIDANCE =
  "A chat reply cannot draw a diagram. When a diagram would explain something better than words, call the diagram.render tool (Mermaid source, or dot or PlantUML) instead of writing a fenced diagram block.";

const KEYS = ["source", "kind"];

export class Diagrams {
  private readonly cache = new Map<string, Configuration>();

  constructor(
    private readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly dataDirectory: string,
    private readonly themesDirectory: string | undefined,
  ) {}

  /** Settings of the admitted profile; a mismatch with the run's revision is refused. */
  private async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const known = this.cache.get(scope.configRevision);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Refusal("Admitted configuration revision mismatch");
    const parsed = configuration(captured.configuration);
    if (this.cache.size > 8) this.cache.clear();
    this.cache.set(scope.configRevision, parsed);
    return parsed;
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
    signal: AbortSignal,
  ): Promise<PluginHostJson> {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).some((key) => !KEYS.includes(key))
    )
      throw new Refusal("Invalid input");
    const { source, kind } = input as { source?: unknown; kind?: unknown };
    if (typeof source !== "string" || source.length < 1 || source.length > 40000)
      throw new Refusal("Invalid source");
    if (kind !== undefined && !KINDS.includes(kind as Kind)) throw new Refusal("Invalid kind");
    let config: Configuration;
    try {
      config = await this.settings(occurrenceId, scope);
    } catch (error) {
      throw new Refusal(
        `Cannot read the diagrams settings: ${String(error instanceof Error ? error.message : error)}`,
      );
    }
    try {
      const done = await render(
        { source, kind: kind as Kind | undefined },
        config,
        this.themesDirectory,
        this.dataDirectory,
        signal,
      );
      const where = done.engine === "builtin" ? "built-in renderer" : done.engine;
      return {
        type: "diagram",
        ok: true,
        summary: `Drew a ${done.type} diagram with the ${where}: ${done.width}x${done.height} px${done.cached ? " (from the cache)" : ""}.`,
        kind: done.kind,
        engine: done.engine,
        diagram: done.type,
        width: done.width,
        height: done.height,
        cached: done.cached,
        paths: [done.path],
      };
    } catch (error) {
      // Source the model can fix, or a renderer the user has to install: a result, not a failed call.
      if (!(error instanceof RenderProblem)) throw error;
      return {
        type: "diagram",
        ok: false,
        summary: error.message.slice(0, 600),
        kind: typeof kind === "string" ? kind : "",
        engine: "",
        diagram: "",
        width: 0,
        height: 0,
        cached: false,
        paths: [],
      };
    }
  }

  /** The guidance instruction, added once per request unless the setting is off. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    if (input.phase !== "model.before_request") return { status: "unchanged" };
    const config = await this.settings(occurrenceId, input.scope);
    if (
      !config.guidance ||
      input.instructions.length >= 128 ||
      input.instructions.includes(GUIDANCE)
    )
      return { status: "unchanged" };
    return { status: "replaced", value: { instructions: [...input.instructions, GUIDANCE] } };
  }
}
