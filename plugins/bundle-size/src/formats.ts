/** What a bundler's stats file says: output files and the modules inside them. */
export type Format = "esbuild" | "webpack" | "visualizer" | "folder";

export interface Output {
  readonly name: string;
  readonly bytes: number;
  readonly gzip?: number;
  readonly brotli?: number;
}

export interface Part {
  readonly path: string;
  readonly bytes: number;
  readonly gzip?: number;
  readonly brotli?: number;
}

export interface Parsed {
  readonly format: Exclude<Format, "folder">;
  /** Webpack's output folder, where its assets are looked for to measure them. */
  readonly outputPath?: string;
  readonly outputs: readonly Output[];
  readonly modules: readonly Part[];
}

type Obj = Record<string, unknown>;
const isObject = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const size = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** An esbuild metafile: each output lists how many bytes every input contributed to it. */
function esbuild(root: Obj, ignored: (name: string) => boolean): Parsed {
  const outputs: Output[] = [];
  const modules = new Map<string, number>();
  for (const [name, output] of Object.entries(root["outputs"] as Obj)) {
    if (ignored(name) || !isObject(output)) continue;
    outputs.push({ name, bytes: size(output["bytes"]) });
    if (!isObject(output["inputs"])) continue;
    for (const [path, input] of Object.entries(output["inputs"]))
      modules.set(
        path,
        (modules.get(path) ?? 0) + (isObject(input) ? size(input["bytesInOutput"]) : 0),
      );
  }
  return {
    format: "esbuild",
    outputs,
    modules: [...modules].map(([path, bytes]) => ({ path, bytes })),
  };
}

/** Modules a webpack stats tree holds; a concatenated module is replaced by the modules inside it. */
function leaves(list: unknown, into: Map<string, number>): void {
  if (!Array.isArray(list)) return;
  for (const entry of list) {
    if (!isObject(entry)) continue;
    if (Array.isArray(entry["modules"]) && entry["modules"].length > 0) {
      leaves(entry["modules"], into);
      continue;
    }
    const name = (text(entry["name"]) || text(entry["identifier"])).split("?")[0] ?? "";
    const bytes = size(entry["size"]);
    if (name !== "" && bytes > 0) into.set(name, Math.max(into.get(name) ?? 0, bytes));
  }
}

/** A webpack `stats.json`: assets with sizes, modules with the size of their source. */
function webpack(root: Obj, ignored: (name: string) => boolean): Parsed {
  const modules = new Map<string, number>();
  if (Array.isArray(root["modules"])) leaves(root["modules"], modules);
  else if (Array.isArray(root["chunks"]))
    for (const chunk of root["chunks"]) if (isObject(chunk)) leaves(chunk["modules"], modules);
  const outputs: Output[] = [];
  if (Array.isArray(root["assets"]))
    for (const asset of root["assets"])
      if (isObject(asset) && text(asset["name"]) !== "" && !ignored(text(asset["name"])))
        outputs.push({ name: text(asset["name"]), bytes: size(asset["size"]) });
  const outputPath = text(root["outputPath"]);
  return {
    format: "webpack",
    ...(outputPath === "" ? {} : { outputPath }),
    outputs,
    modules: [...modules].map(([path, bytes]) => ({ path, bytes })),
  };
}

/** The raw data of a rollup treemap plugin (Rollup, Vite): rendered, gzip and brotli sizes per module. */
function visualizer(root: Obj): Parsed {
  const parts = root["nodeParts"] as Obj;
  const files = new Map<string, { bytes: number; gzip: number; brotli: number }>();
  const modules: Part[] = [];
  for (const meta of Object.values(root["nodeMetas"] as Obj)) {
    if (!isObject(meta) || !isObject(meta["moduleParts"])) continue;
    let [bytes, gzip, brotli] = [0, 0, 0];
    for (const [bundle, uid] of Object.entries(meta["moduleParts"])) {
      const part = parts[String(uid)];
      if (!isObject(part)) continue;
      const mine = {
        bytes: size(part["renderedLength"]),
        gzip: size(part["gzipLength"]),
        brotli: size(part["brotliLength"]),
      };
      bytes += mine.bytes;
      gzip += mine.gzip;
      brotli += mine.brotli;
      const file = files.get(bundle) ?? { bytes: 0, gzip: 0, brotli: 0 };
      files.set(bundle, {
        bytes: file.bytes + mine.bytes,
        gzip: file.gzip + mine.gzip,
        brotli: file.brotli + mine.brotli,
      });
    }
    // oxlint-disable-next-line no-control-regex -- bundlers prefix virtual modules with NUL
    const path = text(meta["id"]).replace(/\u0000/gu, "");
    if (path !== "" && bytes > 0) modules.push({ path, bytes, gzip, brotli });
  }
  const measured = modules.some((part) => (part.gzip ?? 0) > 0);
  return {
    format: "visualizer",
    outputs: [...files].map(([name, file]) =>
      measured ? { name, ...file } : { name, bytes: file.bytes },
    ),
    modules: measured ? modules : modules.map(({ path, bytes }) => ({ path, bytes })),
  };
}

/** Reads a stats file whatever bundler wrote it; undefined when it is none of the known shapes. */
export function parseStats(json: unknown, ignored: (name: string) => boolean): Parsed | undefined {
  if (!isObject(json)) return undefined;
  if (isObject(json["inputs"]) && isObject(json["outputs"])) return esbuild(json, ignored);
  if (isObject(json["nodeParts"]) && isObject(json["nodeMetas"])) return visualizer(json);
  if (
    Array.isArray(json["assets"]) ||
    Array.isArray(json["modules"]) ||
    Array.isArray(json["chunks"])
  )
    return webpack(json, ignored);
  return undefined;
}
