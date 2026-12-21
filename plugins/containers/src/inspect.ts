import { show } from "./parse.ts";
import { plural } from "@synthryn/sypi/sdk/host";

/** An inspect document: whatever the engine printed, read by path. */
export type Doc = Record<string, unknown>;

/** The value at `path` below `doc`, or undefined when any step is missing. */
function dig(doc: unknown, ...path: string[]): unknown {
  let at = doc;
  for (const key of path) {
    if (!at || typeof at !== "object") return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const keys = (value: unknown): string[] =>
  value && typeof value === "object" ? Object.keys(value) : [];

/** The facts of an inspected container that people look for first. */
export function containerFacts(doc: Doc, showEnv: boolean): [string, string][] {
  const health = show(dig(doc, "State", "Health", "Status"));
  const ports = Object.entries((dig(doc, "NetworkSettings", "Ports") ?? {}) as Doc).map(
    ([inner, bound]) => {
      const host = show(dig(list(bound)[0], "HostPort"));
      return host === "" ? inner : `${host}->${inner}`;
    },
  );
  const mounts = list(doc["Mounts"]).map(
    (m) =>
      `${show(dig(m, "Source")) || show(dig(m, "Name")) || "?"}:${show(dig(m, "Destination"))}`,
  );
  const env = list(dig(doc, "Config", "Env"));
  const command = [...list(dig(doc, "Config", "Entrypoint")), ...list(dig(doc, "Config", "Cmd"))];
  const facts: [string, string][] = [
    [
      "state",
      [show(dig(doc, "State", "Status")), health === "" ? "" : `(${health})`]
        .filter(Boolean)
        .join(" "),
    ],
    ["exit code", show(dig(doc, "State", "ExitCode"))],
    ["image", show(dig(doc, "Config", "Image"))],
    ["created", show(doc["Created"])],
    ["command", command.map(show).join(" ")],
    ["restart", show(dig(doc, "HostConfig", "RestartPolicy", "Name"))],
    ["ports", ports.join(", ")],
    ["mounts", mounts.join(", ")],
    ["networks", keys(dig(doc, "NetworkSettings", "Networks")).join(", ")],
    [
      "environment",
      showEnv || env.length === 0
        ? ""
        : `${plural(env.length, "variable")} (hidden; showEnv turns the values on)`,
    ],
  ];
  return facts.filter(([, value]) => value !== "");
}

/** The facts of anything else: its scalar fields and lists of scalars. */
export const scalarFacts = (doc: Doc): [string, string][] =>
  Object.entries(doc).flatMap(([key, value]): [string, string][] => {
    const one = Array.isArray(value) ? value.map(show).join(", ") : show(value);
    return one === "" ? [] : [[key, one]];
  });

/** The document with environment values hidden unless the setting shows them. */
export function masked(doc: Doc, showEnv: boolean): Doc {
  const env = dig(doc, "Config", "Env");
  if (showEnv || !Array.isArray(env)) return doc;
  return {
    ...doc,
    Config: {
      ...(doc["Config"] as Doc),
      Env: env.map((entry) => `${show(entry).split("=")[0]}=[hidden]`),
    },
  };
}
