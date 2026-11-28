import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostJson, PluginHostScope } from "sypi/sdk/host";
import type { Configuration, Direction } from "./config.ts";
import { cycles, find, focus, Scanner, type Deps, type Focus } from "./graph.ts";
import type { Host } from "./host.ts";
import { focusPicture } from "./picture.ts";
import { fit, focusLines, overviewLines } from "./text.ts";

/** A call or command the plugin turns down with words the person or the model can act on. */
export class Refusal extends Error {}

type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against what its schema allows. */
function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

/** The read-only `deps.query` tool and what the panel reads from the workspace. */
export class Graph {
  private serial = 0;
  private readonly scanner: Scanner;

  constructor(
    readonly host: Host,
    readonly workspace: string,
    private readonly dataDirectory: string,
  ) {
    this.scanner = new Scanner(workspace);
  }

  scan(config: Configuration): Deps {
    return this.scanner.scan(config);
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    const config = await this.host.settings(occurrenceId, scope);
    if (!config.enabled) throw new Refusal("The dependency graph is turned off in its settings.");
    const args = argumentsOf(input, ["file", "direction", "depth"]);
    const { file, direction, depth } = args;
    if (
      file !== undefined &&
      (typeof file !== "string" || file.length > 512 || file.includes("\0"))
    )
      throw new Refusal("Invalid file");
    if (
      direction !== undefined &&
      direction !== "in" &&
      direction !== "out" &&
      direction !== "both"
    )
      throw new Refusal("Invalid direction: in, out or both");
    if (
      depth !== undefined &&
      (typeof depth !== "number" ||
        !Number.isSafeInteger(depth) ||
        depth < 1 ||
        depth > config.maxDepth)
    )
      throw new Refusal(`Invalid depth: a whole number from 1 to ${config.maxDepth}`);
    const deps = this.scan(config);
    if (file === undefined || file.trim() === "") {
      const shown = fit(overviewLines(deps, config));
      return {
        text: shown.text,
        files: deps.files.length,
        imports: deps.edges,
        truncated: shown.truncated,
      };
    }
    const found = find(deps, file.trim());
    if (found.file === undefined)
      throw new Refusal(
        `${file} is not in the import graph (languages, include and exclude settings decide which files are).${
          found.candidates.length > 0 ? ` Did you mean: ${found.candidates.join(", ")}?` : ""
        }`,
      );
    const way: Direction = direction ?? "both";
    const view = focus(deps, found.file, way, depth ?? config.depth);
    const shown = fit(focusLines(deps, view, way, config));
    return {
      text: shown.text,
      files: deps.files.length,
      imports: deps.edges,
      truncated: shown.truncated,
    };
  }

  /** Draws the neighbourhood into the plugin's data folder; only the newest few pictures stay. */
  picture(view: Focus, deps: Deps, config: Configuration): string {
    const directory = join(this.dataDirectory, "graph");
    mkdirSync(directory, { recursive: true });
    const path = join(
      directory,
      `deps-${String(Date.now()).padStart(15, "0")}-${++this.serial}.png`,
    );
    writeFileSync(path, focusPicture(view, cycles(deps).members, config).png);
    const old = readdirSync(directory)
      .filter((file) => file.startsWith("deps-"))
      .toSorted();
    for (const file of old.slice(0, Math.max(0, old.length - config.keepImages)))
      rmSync(join(directory, file), { force: true });
    return path;
  }
}
