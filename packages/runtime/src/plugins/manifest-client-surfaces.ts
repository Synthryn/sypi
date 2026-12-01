import {
  CLIENT_SURFACES_VERSION,
  type PluginClientPage,
  type PluginClientTerminal,
  type PluginManifestClientSurfaces,
} from "../../../protocol/src/schemas/plugin-manifest.ts";
import { COMMAND_ICON } from "../../../protocol/src/plugin-contribution-guards.ts";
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
    const { icon, ...required } = fields;
    if (!exactKeys(required, ["id", "title", "slash"])) return undefined;
    if (Object.hasOwn(fields, "icon") && !(typeof icon === "string" && COMMAND_ICON.test(icon)))
      return undefined;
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
 * `clientSurfaces`: the version, the client module that draws them, and at least one page or
 * terminal. Absent is none (`undefined`); anything malformed is also `undefined`, which the caller
 * tells apart by whether the key was there.
 */
export function parseClientSurfaces(value: unknown): PluginManifestClientSurfaces | undefined {
  const fields = object(value);
  if (!fields || !exactKeys(fields, ["version", "module", "pages", "terminals"])) return undefined;
  const { version, module } = fields;
  const declaredPages = pages(fields["pages"]);
  const declaredTerminals = terminals(fields["terminals"]);
  if (
    version !== CLIENT_SURFACES_VERSION ||
    typeof module !== "string" ||
    !ID.test(module) ||
    declaredPages === undefined ||
    declaredTerminals === undefined ||
    declaredPages.length + declaredTerminals.length === 0
  )
    return undefined;
  return { version, module, pages: declaredPages, terminals: declaredTerminals };
}
