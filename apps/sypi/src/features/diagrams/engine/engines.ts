import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import {
  browserConfig,
  MERMAID_SECURE,
  mermaidRefusal,
  readableRoots,
  sandboxCommand,
  sandboxSupported,
  sandboxProfile,
} from "./mermaid-guard.ts";
import type { Options } from "./options.ts";
import { tameMermaidStyles } from "./contrast.ts";
import type { Palette } from "../../../../../../packages/plugin-sdk/src/draw/hex.ts";

/** A renderer failure the model can act on (bad source, program missing); the message is for the model. */
export class RenderProblem extends Error {}

const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";
const MAX_OUTPUT = 32 * 1024 * 1024;

const runnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** The executable `name` names: a path as given, or the first match on the search path. */
export function find(name: string, searchPath = process.env["PATH"]): string | undefined {
  if (isAbsolute(name) || name.includes("/")) return runnable(name) ? name : undefined;
  const search = [
    searchPath,
    join(homedir(), ".local", "bin"),
    join(homedir(), ".npm-global", "bin"),
    DEFAULT_PATH,
  ]
    .filter(Boolean)
    .join(delimiter);
  for (const directory of search.split(delimiter).filter(Boolean)) {
    const candidate = join(directory, name);
    if (runnable(candidate)) return candidate;
  }
  return undefined;
}

/** A small fixed environment: the runtime's own is not handed to a renderer. */
function environment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  return {
    PATH: [
      process.env["PATH"],
      join(homedir(), ".local", "bin"),
      join(homedir(), ".npm-global", "bin"),
      DEFAULT_PATH,
    ]
      .filter(Boolean)
      .join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
    ...extra,
  };
}

interface Run {
  readonly code: number | null;
  readonly stdout: Buffer;
  readonly stderr: string;
}

function execute(
  program: string,
  args: readonly string[],
  input: string | undefined,
  seconds: number,
  signal: AbortSignal | undefined,
  extra?: NodeJS.ProcessEnv,
): Promise<Run> {
  let resolve!: (run: Run) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Run>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const child = spawn(program, [...args], {
    env: environment(extra),
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
  });
  const out: Buffer[] = [];
  let size = 0;
  let stderr = "";
  let timedOut = false;
  const kill = () => child.kill("SIGKILL");
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, seconds * 1000);
  signal?.addEventListener("abort", kill, { once: true });
  if (signal?.aborted) kill();
  child.stdout.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_OUTPUT) kill();
    else out.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < 4000) stderr += chunk.toString("utf8");
  });
  child.stdin.on("error", () => undefined);
  child.on("error", (error) => {
    clearTimeout(timer);
    reject(new RenderProblem(`could not start ${program}: ${error.message}`));
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", kill);
    if (signal?.aborted) reject(new RenderProblem(`${program} was cancelled`));
    else if (timedOut) reject(new RenderProblem(`${program} did not finish in ${seconds} seconds`));
    else if (size > MAX_OUTPUT)
      reject(new RenderProblem(`${program} produced more than ${MAX_OUTPUT} bytes`));
    else resolve({ code, stdout: Buffer.concat(out), stderr });
  });
  child.stdin.end(input);
  return promise;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height of a PNG, or undefined when the bytes are not one. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const b = Buffer.from(bytes.subarray(0, 24));
  if (b.length < 24 || !b.subarray(0, 8).equals(PNG_SIGNATURE)) return undefined;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

export interface Request {
  readonly source: string;
  readonly config: Options;
  readonly palette: Palette;
  /** Multiplier on the base pixel density, to bring a first result inside the size caps. */
  readonly factor: number;
  readonly signal: AbortSignal | undefined;
  /** A scratch folder this render may use. */
  readonly scratch: string;
}

const quote = (value: string) => `"${value}"`;

/** The graph source with the theme's colours set first, so the author's own attributes still win. */
export function themedDot(source: string, palette: Palette): string {
  const open = source.indexOf("{");
  if (open < 0) throw new RenderProblem("a dot graph needs a body in { }");
  const face = 'fontname="Helvetica"';
  const defaults = [
    `graph [bgcolor=${quote(palette.canvas)}, fontcolor=${quote(palette.ink)}, pad="0.3", ${face}];`,
    `node [style="filled", fillcolor=${quote(palette.surface)}, color=${quote(palette.accent)}, fontcolor=${quote(palette.ink)}, ${face}];`,
    `edge [color=${quote(palette.subtle)}, fontcolor=${quote(palette.ink)}, ${face}];`,
  ].join(" ");
  return `${source.slice(0, open + 1)} ${defaults} ${source.slice(open + 1)}`;
}

/** Attributes and tags that make a renderer open a file or fetch a URL named in the diagram. */
const DOT_FILE_ATTRIBUTES = /\b(?:image|shapefile|imagepath|fontpath|stylesheet)"?\s*=|<\s*img\b/iu;
/**
 * Graphviz reads any file `image=`, `shapefile=` or `<IMG>` names, and its SERVER_NAME sandbox is gone in
 * current releases. So the source is parsed once with `-Tcanon` (no layout, no file access; string
 * concatenation and quoting are resolved) and refused when the canonical form names such an attribute.
 */
export async function renderDot(request: Request, program: string): Promise<Buffer> {
  const { config, palette } = request;
  const dpi = Math.round(96 * config.scale * request.factor);
  const size = `${(config.maxWidth / dpi).toFixed(2)},${(config.maxHeight / dpi).toFixed(2)}`;
  const parsed = await execute(
    program,
    ["-Tcanon"],
    request.source,
    config.timeoutSeconds,
    request.signal,
  );
  if (parsed.code !== 0)
    throw new RenderProblem(`dot rejected the graph: ${firstLines(parsed.stderr)}`);
  const canonical = parsed.stdout.toString("utf8");
  if (DOT_FILE_ATTRIBUTES.test(canonical))
    throw new RenderProblem(
      "dot graphs may not use image, shapefile, imagepath, fontpath, stylesheet or <IMG>: they read local files",
    );
  const run = await execute(
    program,
    ["-Tpng", `-Gdpi=${dpi}`, `-Gsize=${size}`],
    themedDot(canonical, palette),
    config.timeoutSeconds,
    request.signal,
  );
  if (run.code !== 0) throw new RenderProblem(`dot rejected the graph: ${firstLines(run.stderr)}`);
  return png(run.stdout, "dot");
}

/**
 * What makes an SVG open a file, fetch a URL or run code. librsvg loads nothing outside the base
 * folder by default, but a model's picture has no business naming a file or an address at all.
 * shortcut: a textual refusal, not an XML parse; a trick that dodges it is still stopped by librsvg.
 */
const SVG_ACTIVE =
  /<!(?:DOCTYPE|ENTITY)|<\s*(?:script|foreignObject|iframe)\b|\b(?:xlink:)?href\s*=\s*["'](?!#|data:image\/(?:png|jpeg|gif|webp);base64,)|@import|url\(\s*["']?(?!#)|<\?xml-stylesheet/iu;

/** An SVG as a PNG in the theme's canvas colour, through librsvg's `rsvg-convert`. */
export async function renderSvg(request: Request, program: string): Promise<Buffer> {
  const { config, palette } = request;
  if (SVG_ACTIVE.test(request.source))
    throw new RenderProblem(
      "SVG pictures may not use scripts, foreignObject, external links, <!DOCTYPE>, @import or url(...) other than #id: they read files or addresses",
    );
  const run = await execute(
    program,
    [
      "-f",
      "png",
      "-z",
      String(config.scale * request.factor),
      "-b",
      palette.canvas,
      "--no-keep-image-data",
    ],
    request.source,
    config.timeoutSeconds,
    request.signal,
  );
  if (run.code !== 0)
    throw new RenderProblem(`rsvg-convert rejected the SVG: ${firstLines(run.stderr)}`);
  return png(run.stdout, "rsvg-convert");
}

/** PlantUML source with the theme's colours set as a root style, after `@start...`. */
export function themedPlantuml(source: string, palette: Palette, dpi: number): string {
  const start = /^\s*@start\w+[^\n]*\n/mu.exec(source);
  if (!start)
    throw new RenderProblem("PlantUML source starts with @startuml (or another @start line)");
  const style = [
    "<style>",
    "root {",
    `  BackgroundColor ${palette.canvas}`,
    `  FontColor ${palette.ink}`,
    `  LineColor ${palette.accent}`,
    "}",
    "</style>",
    `skinparam dpi ${dpi}`,
    `skinparam shadowing false`,
    `skinparam ArrowColor ${palette.subtle}`,
    "",
  ].join("\n");
  const end = start.index + start[0].length;
  return `${source.slice(0, end)}${style}${source.slice(end)}`;
}

export async function renderPlantuml(request: Request, program: string): Promise<Buffer> {
  const { config, palette } = request;
  const dpi = Math.round(96 * config.scale * request.factor);
  const run = await execute(
    program,
    ["-tpng", "-pipe", "-charset", "UTF-8"],
    themedPlantuml(request.source, palette, dpi),
    config.timeoutSeconds,
    request.signal,
    // Includes can read files: the sandbox profile refuses them.
    { PLANTUML_SECURITY_PROFILE: "SANDBOX" },
  );
  if (run.code !== 0 && run.stdout.length === 0)
    throw new RenderProblem(`plantuml failed: ${firstLines(run.stderr)}`);
  return png(run.stdout, "plantuml");
}

export async function renderMmdc(request: Request, program: string): Promise<Buffer> {
  const { config, palette } = request;
  const refused = await mermaidRefusal(request.source);
  if (refused !== undefined) throw new RenderProblem(refused);
  const base = join(request.scratch, randomUUID());
  mkdirSync(base, { recursive: true });
  const input = join(base, "diagram.mmd");
  const output = join(base, "diagram.png");
  const settings = join(base, "config.json");
  const puppeteer = join(base, "puppeteer.json");
  try {
    writeFileSync(input, tameMermaidStyles(request.source, palette));
    writeFileSync(
      settings,
      JSON.stringify({
        theme: "base",
        securityLevel: "strict",
        flowchart: { htmlLabels: false },
        // Mermaid lets a diagram's directives and front matter override any key not listed here
        // (its own default list is only securityLevel and a few limits).
        secure: [...MERMAID_SECURE],
        themeVariables: {
          darkMode: palette.scheme === "dark",
          background: palette.canvas,
          primaryColor: palette.surface,
          primaryTextColor: palette.ink,
          primaryBorderColor: palette.accent,
          secondaryColor: palette.raised,
          secondaryTextColor: palette.ink,
          tertiaryColor: palette.raised,
          tertiaryTextColor: palette.ink,
          lineColor: palette.subtle,
          textColor: palette.ink,
          noteBkgColor: palette.raised,
          noteTextColor: palette.ink,
          noteBorderColor: palette.border,
          actorBkg: palette.surface,
          actorBorder: palette.accent,
          actorTextColor: palette.ink,
          signalColor: palette.subtle,
          signalTextColor: palette.ink,
        },
      }),
    );
    const args = [
      "-i",
      input,
      "-o",
      output,
      "-c",
      settings,
      "-b",
      palette.canvas,
      "-s",
      String(Math.max(1, Math.round(config.scale * request.factor * 100) / 100)),
      "-q",
      "-p",
      puppeteer,
    ];
    // The browser gets no network flags, and (on macOS) a profile that hides the user's files from it.
    const sandboxed = config.mmdcSandbox && sandboxSupported();
    let browser: Record<string, unknown>;
    try {
      browser = browserConfig(config.mmdcBrowserConfig, sandboxed);
    } catch (error) {
      throw new RenderProblem(
        `could not read the mermaid-cli browser config ${config.mmdcBrowserConfig}: ${(error as Error).message}`,
      );
    }
    writeFileSync(puppeteer, JSON.stringify(browser));
    const guarded = sandboxed
      ? sandboxCommand(
          program,
          args,
          sandboxProfile(
            readableRoots(
              program,
              find("node"),
              typeof browser["executablePath"] === "string" ? browser["executablePath"] : "",
            ),
            base,
          ),
        )
      : { program, args };
    const run = await execute(
      guarded.program,
      guarded.args,
      undefined,
      config.timeoutSeconds,
      request.signal,
      { TMPDIR: base },
    );
    if (run.code !== 0)
      throw new RenderProblem(
        `mermaid-cli failed: ${firstLines(run.stderr || run.stdout.toString("utf8"))}`,
      );
    return png(readFileSync(output), "mermaid-cli");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const firstLines = (text: string) =>
  text.trim().split("\n").slice(0, 6).join(" ").slice(0, 600) || "no details";

function png(bytes: Buffer, who: string): Buffer {
  if (!pngSize(bytes)) throw new RenderProblem(`${who} did not produce a PNG picture`);
  return bytes;
}
