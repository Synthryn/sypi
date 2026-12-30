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
import type { Options } from "./options.ts";
import {
  find,
  pngSize,
  renderDot,
  renderMmdc,
  renderPlantuml,
  renderSvg,
  RenderProblem,
  type Request,
} from "./engines.ts";
import { builtin } from "./pool.ts";
import { BUILTIN_TYPES, mermaidType } from "./mermaid.ts";
import type { Palette } from "../../../../../../packages/plugin-sdk/src/draw/hex.ts";
import { drawable } from "../../../../../../packages/plugin-sdk/src/draw/font.ts";
import { fitFactor, MIN_SCALE, tooLarge } from "./scene.ts";

export type Kind = "mermaid" | "dot" | "plantuml" | "svg";

export interface Rendered {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly kind: Kind;
  /** What drew it: "builtin", "mmdc", "dot", "plantuml" or "svg". */
  readonly engine: string;
  /** The diagram type for Mermaid ("flowchart", "sequence", ...), else the kind. */
  readonly type: string;
  readonly width: number;
  readonly height: number;
  readonly cached: boolean;
}

/** Bumped whenever the built-in drawing changes, so older cached pictures are not reused. */
const DRAWING = 4;
/** Drawing units per font pixel in the built-in renderer. */
const TEXT_SIZE = 2;

/** `<svg` starts an SVG; `@startuml` starts PlantUML; `graph name {` or `digraph {` is Graphviz; anything else is Mermaid. */
export function detectKind(source: string): Kind {
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/iu.test(source)) return "svg";
  if (/^\s*@start\w+/mu.test(source)) return "plantuml";
  if (/^\s*(?:strict\s+)?(?:di)?graph\s*(?:"[^"]*"|[\w.]*)\s*\{/u.test(source)) return "dot";
  return "mermaid";
}

const INSTALL: Record<string, string> = {
  mmdc: "mermaid-cli (mmdc): npm install -g @mermaid-js/mermaid-cli",
  dot: "Graphviz (dot): brew install graphviz, or your package manager",
  svg: "librsvg (rsvg-convert): brew install librsvg, or your package manager",
  plantuml: "PlantUML: brew install plantuml, or your package manager",
};
const missing = (program: string, setting: string) =>
  new RenderProblem(
    `${program} is not installed, and nothing is downloaded for you. Install ${INSTALL[program]}, or set diagrams.${setting} in Settings to its path.`,
  );

interface Plan {
  readonly kind: Kind;
  readonly type: string;
  readonly engine: "builtin" | "mmdc" | "dot" | "plantuml" | "svg";
  /** Executable of an external engine. */
  readonly program: string;
}

/** The first few characters the built-in font cannot draw; comment lines are never drawn. */
function undrawableChars(source: string): string {
  const lost = new Set<string>();
  // Composed first, as the font reads it: a letter and its combining mark are one glyph.
  for (const char of source.replace(/^\s*%%.*$/gmu, "").normalize("NFC")) {
    if (char === "?" || /\s/u.test(char) || drawable(char) !== "?") continue;
    if (lost.add(char).size === 8) break;
  }
  return [...lost].join(" ");
}

function plan(kind: Kind, source: string, config: Options): Plan {
  if (kind !== "mermaid") {
    const setting = `${kind}Path` as const;
    const program = find(config[setting]);
    if (!program) throw missing(kind, setting);
    return { kind, type: kind, engine: kind, program };
  }
  const type = mermaidType(source);
  const known = (BUILTIN_TYPES as readonly string[]).includes(type);
  if (config.mermaidEngine !== "mmdc" && known) {
    const lost = undrawableChars(source);
    if (lost === "") return { kind, type, engine: "builtin", program: "" };
    // "auto" hands what the built-in font cannot draw to mermaid-cli when it is installed.
    const external = config.mermaidEngine === "auto" ? find(config.mmdcPath) : undefined;
    if (external) return { kind, type, engine: "mmdc", program: external };
    throw new RenderProblem(
      `The diagram font has Latin, Greek and Cyrillic letters only, so these would be drawn as "?": ${lost}. mermaid-cli draws them (diagrams.mermaidEngine auto or mmdc, once installed).`,
    );
  }
  if (config.mermaidEngine === "builtin")
    throw new RenderProblem(
      `The built-in renderer draws ${BUILTIN_TYPES.join(", ")} diagrams; "${type}" is not one of them. Set diagrams.mermaidEngine to auto or mmdc in Settings and install mermaid-cli.`,
    );
  const program = find(config.mmdcPath);
  if (!program)
    throw new RenderProblem(
      known
        ? `mmdc is not installed (diagrams.mermaidEngine is mmdc). Install ${INSTALL["mmdc"]}, or set it to auto.`
        : `The built-in renderer draws flowcharts, state diagrams and sequence diagrams; "${type}" needs ${INSTALL["mmdc"]} (nothing is downloaded for you).`,
    );
  return { kind, type, engine: "mmdc", program };
}

function key(kind: Kind, source: string, chosen: Plan, config: Options, palette: Palette): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        DRAWING,
        kind,
        source,
        chosen.engine,
        chosen.program,
        palette,
        config.scale,
        config.maxWidth,
        config.maxHeight,
        config.mmdcBrowserConfig,
        config.mmdcSandbox,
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

/** Draws `source` into `directory` (the render cache), or returns the picture an earlier call left there. */
export async function render(
  input: { readonly source: string; readonly kind: Kind | undefined },
  config: Options,
  palette: Palette,
  directory: string,
  signal: AbortSignal | undefined,
): Promise<Rendered> {
  const source = input.source.replace(/\r\n?/gu, "\n");
  if (source.trim() === "") throw new RenderProblem("The diagram source is empty.");
  if (source.length > config.maxSourceChars)
    throw new RenderProblem(
      `The diagram source is ${source.length} characters; the limit is ${config.maxSourceChars} (diagrams.maxSourceChars).`,
    );
  const kind = input.kind ?? detectKind(source);
  const chosen = plan(kind, source, config);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const name = `${key(kind, source, chosen, config, palette)}.png`;
  const path = join(directory, name);
  const done = (bytes: Uint8Array, cached: boolean): Rendered => {
    const size = pngSize(bytes) ?? { width: 0, height: 0 };
    return {
      path,
      bytes,
      kind,
      engine: chosen.engine,
      type: chosen.type,
      width: size.width,
      height: size.height,
      cached,
    };
  };
  try {
    const bytes = readFileSync(path);
    const now = new Date();
    utimesSync(path, now, now);
    return done(bytes, true);
  } catch {
    // Not cached yet.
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
  config: Options,
  palette: Palette,
  scratch: string,
  signal: AbortSignal | undefined,
): Promise<Buffer> {
  if (chosen.engine === "builtin") {
    const look = { palette, textSize: TEXT_SIZE };
    const png = await builtin.draw(
      {
        type: chosen.type,
        source,
        look,
        scale: config.scale,
        maxWidth: config.maxWidth,
        maxHeight: config.maxHeight,
      },
      signal,
    );
    return Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  }
  const run = (request: Request) =>
    chosen.engine === "dot"
      ? renderDot(request, chosen.program)
      : chosen.engine === "plantuml"
        ? renderPlantuml(request, chosen.program)
        : chosen.engine === "svg"
          ? renderSvg(request, chosen.program)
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
  const fit = fitFactor(size.width, size.height, config.maxWidth, config.maxHeight);
  if (fit < MIN_SCALE) throw new RenderProblem(tooLarge(fit));
  const factor = fit * 0.98;
  return run({ ...request, factor });
}
