import type { Preview, RemoteObject } from "./cdp.ts";
import { clip } from "@synthryn/sypi/sdk/host";

const MAX = 200;
const clipValue = (text: string) => clip(text, MAX);

function shown(type: string, subtype: string | undefined, value: string | undefined): string {
  if (type === "string") return JSON.stringify(clipValue(value ?? ""));
  if (type === "function") return "ƒ";
  return subtype === "null" ? "null" : (value ?? type);
}

function preview(description: string, array: boolean, p: Preview): string {
  const more = p.overflow ? ", …" : "";
  if (p.entries)
    return `${description} {${p.entries
      .map((e) => (e.key ? `${e.key.description} => ${e.value.description}` : e.value.description))
      .join(", ")}${more}}`;
  const items = p.properties.map((x) =>
    array ? shown(x.type, x.subtype, x.value) : `${x.name}: ${shown(x.type, x.subtype, x.value)}`,
  );
  return `${description} ${array ? "[" : "{"}${items.join(", ")}${more}${array ? "]" : "}"}`;
}

/** One line for a value: strings quoted, objects with a short preview of their contents. */
export function describe(object: RemoteObject): string {
  switch (object.type) {
    case "undefined":
      return "undefined";
    case "string":
      return JSON.stringify(clipValue(String(object.value)));
    case "number":
    case "boolean":
      return object.unserializableValue ?? String(object.value);
    case "bigint":
    case "symbol":
      return object.description ?? object.type;
    case "function":
      return clipValue((object.description ?? "function").split("\n")[0] ?? "function");
    default: {
      if (object.subtype === "null") return "null";
      const description = object.description ?? object.className ?? "Object";
      return object.preview
        ? clipValue(preview(description, object.subtype === "array", object.preview))
        : clipValue(description);
    }
  }
}

export const typeOf = (object: RemoteObject) => object.subtype ?? object.className ?? object.type;
