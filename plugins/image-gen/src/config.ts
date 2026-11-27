export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
}
export interface Configuration {
  readonly generations: Destination;
  readonly edits: Destination | undefined;
  readonly model: string;
  readonly size: string;
  readonly folder: string;
  readonly responseFormat: "b64_json" | "omit";
}

export const SETUP =
  'Image generation is not set up: add the package settings with a "generations" destination (profile editor, Plugins, Review package settings)';
const fail = (detail: string) => new Error(`Invalid image-gen configuration: ${detail}`);
const object = (value: unknown, what: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail(what);
  return value as Record<string, unknown>;
};
const only = (value: Record<string, unknown>, keys: readonly string[], what: string) => {
  if (Object.keys(value).some((key) => !keys.includes(key))) throw fail(what);
};
const text = (value: unknown, what: string, max: number): string => {
  if (typeof value !== "string" || value.length < 1 || value.length > max) throw fail(what);
  return value;
};
const destination = (value: unknown, what: string): Destination => {
  const input = object(value, what);
  only(input, ["destinationId", "destinationRevision"], what);
  return {
    destinationId: text(input["destinationId"], `${what}.destinationId`, 128),
    destinationRevision: text(input["destinationRevision"], `${what}.destinationRevision`, 128),
  };
};
/** The image size sent to the server: `auto` or `<width>x<height>`. */
export const SIZE = /^(?:auto|[0-9]{2,5}x[0-9]{2,5})$/u;

/**
 * Package settings: the approved destination of the generations endpoint (and optionally of the
 * edits endpoint, used when a reference image is given), the model, a default size, the workspace
 * folder pictures are saved in and whether `response_format` is sent. `null` means not set up.
 */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) throw new Error(SETUP);
  const input = object(value, "settings");
  only(input, ["generations", "edits", "model", "size", "folder", "responseFormat"], "settings");
  const folder = input["folder"] === undefined ? "generated-images" : input["folder"];
  const parts = typeof folder === "string" ? folder.split(/[\\/]/u) : [];
  if (
    typeof folder !== "string" ||
    folder.length < 1 ||
    folder.length > 200 ||
    folder.startsWith("/") ||
    /^[a-zA-Z]:/u.test(folder) ||
    parts.some((part) => part === ".." || part === "")
  )
    throw fail("folder must be a relative path inside the workspace");
  const size = input["size"] === undefined ? "1024x1024" : input["size"];
  if (typeof size !== "string" || !SIZE.test(size)) throw fail("size");
  const format = input["responseFormat"] === undefined ? "b64_json" : input["responseFormat"];
  if (format !== "b64_json" && format !== "omit") throw fail("responseFormat");
  return {
    generations: destination(input["generations"], "generations"),
    edits: input["edits"] === undefined ? undefined : destination(input["edits"], "edits"),
    model: input["model"] === undefined ? "gpt-image-1" : text(input["model"], "model", 128),
    size,
    folder,
    responseFormat: format,
  };
}
