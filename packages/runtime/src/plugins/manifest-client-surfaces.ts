import {
  CLIENT_SURFACES_VERSION,
  type PluginClientPage,
  type PluginClientTerminal,
  type PluginManifestClientSurfaces,
} from "../../../protocol/src/schemas/plugin-manifest.ts";
import { COMMAND_ICON } from "../../../protocol/src/plugin-contribution-guards.ts";
import { isPluginHostId } from "../../../protocol/src/plugin-host-guards.ts";
import { exactKeys, object, text } from "./manifest-values.ts";

const ID = /^[a-z][a-z0-9-]{0,63}$/u;
const MAX_SURFACES = 8;
const MAX_SLASH = 4;

function pages(value: unknown): readonly PluginClientPage[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_SURFACES) return undefined;
  const parsed: PluginClientPage[] = [];
  for (const item of value) {
    const fields = object(item);
    if (!fields) return undefined;
    const { icon, view, ...required } = fields;
    if (!exactKeys(required, ["id", "title", "slash"])) return undefined;
    if (Object.hasOwn(fields, "icon") && !(typeof icon === "string" && COMMAND_ICON.test(icon)))
      return undefined;
    if (Object.hasOwn(fields, "view") && !isPluginHostId(view)) return undefined;
    const { id, title, slash } = required;
    if (
      typeof id !== "string" ||
      !ID.test(id) ||
      text(title, 64) === undefined ||
      !Array.isArray(slash) ||
      slash.length > MAX_SLASH ||
      !slash.every((name) => typeof name === "string" && ID.test(name)) ||
      new Set(slash).size !== slash.length ||
      parsed.some((known) => known.id === id)
    )
      return undefined;
    parsed.push({
      id,
      title: title as string,
      slash: slash as string[],
      ...(typeof icon === "string" ? { icon } : {}),
      ...(typeof view === "string" ? { view } : {}),
    });
  }
  return parsed;
}

function terminals(value: unknown): readonly PluginClientTerminal[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_SURFACES) return undefined;
  const parsed: PluginClientTerminal[] = [];
  for (const item of value) {
    const fields = object(item);
    if (!fields || !exactKeys(fields, ["id", "title"])) return undefined;
    const { id, title } = fields;
    if (
      typeof id !== "string" ||
      !ID.test(id) ||
      text(title, 64) === undefined ||
      parsed.some((known) => known.id === id)
    )
      return undefined;
    parsed.push({ id, title: title as string });
  }
  return parsed;
}

/**
 * `clientSurfaces`: the version, the client module that draws them (optional when every page
 * names a view the host draws), and at least one page or terminal. Absent is none (`undefined`);
 * anything malformed is also `undefined`, which the caller tells apart by whether the key was there.
 */
export function parseClientSurfaces(value: unknown): PluginManifestClientSurfaces | undefined {
  const fields = object(value);
  if (!fields) return undefined;
  const { module, ...required } = fields;
  if (!exactKeys(required, ["version", "pages", "terminals"])) return undefined;
  const { version } = required;
  if (Object.hasOwn(fields, "module") && !(typeof module === "string" && ID.test(module)))
    return undefined;
  const declaredPages = pages(fields["pages"]);
  const declaredTerminals = terminals(fields["terminals"]);
  if (
    version !== CLIENT_SURFACES_VERSION ||
    declaredPages === undefined ||
    declaredTerminals === undefined ||
    declaredPages.length + declaredTerminals.length === 0 ||
    // Without a client module nothing else could draw a page.
    (module === undefined && declaredPages.some((page) => page.view === undefined))
  )
    return undefined;
  return {
    version,
    ...(typeof module === "string" ? { module } : {}),
    pages: declaredPages,
    terminals: declaredTerminals,
  };
}
