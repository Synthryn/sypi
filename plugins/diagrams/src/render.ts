import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Configuration } from "./config.ts";
import {
  find,
  pngSize,
  renderDot,
  renderMmdc,
  renderPlantuml,
  RenderProblem,
  type Request,
} from "./engines.ts";
import { SyntaxProblem } from "./source.ts";
import { TooLarge } from "./flow-draw.ts";
import { BUILTIN_TYPES, mermaidScene, mermaidType } from "./mermaid.ts";
import { palette as paletteOf, type Palette } from "./palette.ts";
import { draw } from "./scene.ts";

export type Kind = "mermaid" | "dot" | "plantuml";
export const KINDS: readonly Kind[] = ["mermaid", "dot", "plantuml"];

export interface Rendered {
  readonly path: string;
  readonly kind: Kind;
  /** What drew it: "builtin", "mmdc", "dot" or "plantuml". */
  readonly engine: string;
  /** The diagram type for Mermaid ("flowchart", "sequence", ...), else the kind. */
  readonly type: string;
  readonly width: number;
  readonly height: number;
  readonly cached: boolean;
}

/** Bumped whenever the built-in drawing changes, so older cached pictures are not reused. */
const DRAWING = 1;

/** `@startuml` starts PlantUML; `graph name {` or `digraph {` is Graphviz; anything else is Mermaid. */
export function detectKind(source: string): Kind {
  if (/^\s*@start\w+/mu.test(source)) return "plantuml";
  if (/^\s*(?:strict\s+)?(?:di)?graph\s*(?:"[^"]*"|[\w.]*)\s*\{/u.test(source)) return "dot";
  return "mermaid";
}

const INSTALL: Record<string, string> = {
  mmdc: "mermaid-cli (mmdc): npm install -g @mermaid-js/mermaid-cli",
  dot: "Graphviz (dot): brew install graphviz, or your package manager",
  plantuml: "PlantUML: brew install plantuml, or your package manager",
};
const missing = (program: string, setting: string) =>
  new RenderProblem(
    `${program} is not installed, and nothing is downloaded for you. Install ${INSTALL[program]}, or set ${setting} in the diagrams settings to its path.`,
  );

interface Plan {
  readonly kind: Kind;
  readonly type: string;
  readonly engine: "builtin" | "mmdc" | "dot" | "plantuml";
  /** Executable of an external engine. */
  readonly program: string;
}

function plan(kind: Kind, source: string, config: Configuration): Plan {
  if (kind === "dot") {
    const program = find(config.dotPath);
    if (!program) throw missing("dot", "dotPath");
    return { kind, type: "dot", engine: "dot", program };
  }
  if (kind === "plantuml") {
    const program = find(config.plantumlPath);
    if (!program) throw missing("plantuml", "plantumlPath");
    return { kind, type: "plantuml", engine: "plantuml", program };
  }
  const type = mermaidType(source);
  const known = (BUILTIN_TYPES as readonly string[]).includes(type);
  if (config.mermaidEngine !== "mmdc" && known)
    return { kind, type, engine: "builtin", program: "" };
  if (config.mermaidEngine === "builtin")
    throw new RenderProblem(
      `The built-in renderer draws ${BUILTIN_TYPES.join(", ")} diagrams; "${type}" is not one of them. Set mermaidEngine to auto or mmdc and install mermaid-cli, or draw it as a flowchart.`,
    );
  const program = find(config.mmdcPath);
  if (!program)
    throw new RenderProblem(
      known
        ? `mmdc is not installed (mermaidEngine is mmdc). Install ${INSTALL["mmdc"]}, or set mermaidEngine to auto.`
        : `The built-in renderer draws flowcharts, state diagrams and sequence diagrams; "${type}" needs ${INSTALL["mmdc"]} (nothing is downloaded for you). Or draw it as a flowchart.`,
    );
  return { kind, type, engine: "mmdc", program };
}

function key(
  kind: Kind,
  source: string,
  chosen: Plan,
  config: Configuration,
  palette: Palette,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        DRAWING,
        kind,
        source,
        chosen.engine,
        chosen.program,
        palette,
        config.transparent,
        config.scale,
        config.textSize,
        config.maxWidth,
        config.maxHeight,
        config.mmdcBrowserConfig,
      ]),
    )
    .digest("hex")
    .slice(0, 40);
}

/** Drops the least recently used pictures until the folder fits `megabytes`; `keep` is never dropped. */
export function prune(directory: string, megabytes: number, keep: string): void {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".png"))
    .map((name) => {
      const { size, mtimeMs } = statSync(join(directory, name));
      return { name, size, mtimeMs };
    })
    .toSorted((a, b) => b.mtimeMs - a.mtimeMs);
  let total = 0;
  for (const file of files) {
    total += file.size;
    if (total > megabytes * 1024 * 1024 && file.name !== keep)
      rmSync(join(directory, file.name), { force: true });
  }
}

export async function render(
  input: { readonly source: string; readonly kind: Kind | undefined },
  config: Configuration,
  themesDirectory: string | undefined,
  dataDirectory: string,
  signal: AbortSignal | undefined,
): Promise<Rendered> {
  const source = input.source.replace(/\r\n/gu, "\n");
  if (source.trim() === "") throw new RenderProblem("The diagram source is empty.");
  if (source.length > config.maxSourceChars)
    throw new RenderProblem(
      `The diagram source is ${source.length} characters; the limit is ${config.maxSourceChars} (maxSourceChars).`,
    );
  const kind = input.kind ?? detectKind(source);
  const palette = (() => {
    try {
      return paletteOf(config, themesDirectory);
    } catch (error) {
      throw new RenderProblem(String(error instanceof Error ? error.message : error));
    }
  })();
  const chosen = plan(kind, source, config);
  const directory = join(dataDirectory, "cache");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const name = `${key(kind, source, chosen, config, palette)}.png`;
  const path = join(directory, name);
  const done = (bytes: Uint8Array, cached: boolean): Rendered => {
    const size = pngSize(bytes) ?? { width: 0, height: 0 };
    return {
      path,
      kind,
      engine: chosen.engine,
      type: chosen.type,
      width: size.width,
      height: size.height,
      cached,
    };
  };
  if (config.cache) {
    try {
      const bytes = readFileSync(path);
      const now = new Date();
      utimesSync(path, now, now);
      return done(bytes, true);
    } catch {
      // Not cached yet.
    }
  }
  const bytes = await produce(chosen, source, config, palette, directory, signal);
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, bytes, { mode: 0o600 });
  renameSync(partial, path);
  prune(directory, config.cacheMegabytes, name);
  return done(bytes, false);
}

async function produce(
  chosen: Plan,
  source: string,
  config: Configuration,
  palette: Palette,
  scratch: string,
  signal: AbortSignal | undefined,
): Promise<Buffer> {
  if (chosen.engine === "builtin") {
    const look = { palette, textSize: config.textSize };
    try {
      return draw(
        mermaidScene(chosen.type, source, look),
        look,
        config.scale,
        config.maxWidth,
        config.maxHeight,
        config.transparent,
      ).png;
    } catch (error) {
      if (error instanceof SyntaxProblem || error instanceof TooLarge)
        throw new RenderProblem(`Mermaid ${chosen.type} diagram: ${error.message}`);
      throw error;
    }
  }
  const run = (request: Request) =>
    chosen.engine === "dot"
      ? renderDot(request, chosen.program)
      : chosen.engine === "plantuml"
        ? renderPlantuml(request, chosen.program)
        : renderMmdc(request, chosen.program);
  const request: Request = {
    source,
    config,
    palette,
    factor: 1,
    signal,
    scratch: join(scratch, "tmp"),
  };
  const first = await run(request);
  const size = pngSize(first);
  if (!size || (size.width <= config.maxWidth && size.height <= config.maxHeight)) return first;
  // Too big: once more, smaller by the factor that fits.
  const factor = Math.min(config.maxWidth / size.width, config.maxHeight / size.height) * 0.98;
  return run({ ...request, factor });
}
