import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { MarketError } from "./host.ts";
import { readSample } from "./sample.ts";
import { keyOf, type Launch, type Need, type Server } from "./server.ts";

/** The most bytes one approved `workspace.write` holds. */
const WRITE_LIMIT = 24 * 1024;
const LIVE = "mcpServers";
/** Servers switched off keep their entry here, where the host's importer does not look. */
const PARKED = "x-sypi-disabled";

type Doc = Record<string, unknown>;
type Entries = Record<string, unknown>;

/** The config file as the plugin last read it: what a write must be bound to. */
export interface Loaded {
  readonly file: string;
  readonly label: string;
  readonly doc: Doc;
  /** SHA-256 of the file, or null when it does not exist yet. */
  readonly digest: string | null;
}

export function load(workspace: string, label: string): Loaded {
  const file = resolve(workspace, label);
  if (!existsSync(file)) return { file, label, doc: {}, digest: null };
  const sample = readSample(workspace, label, 256 * 1024);
  if (sample.truncated || sample.lossy)
    throw new MarketError(`${label} is too large or not UTF-8 text; edit it by hand.`);
  let doc: unknown;
  try {
    doc = JSON.parse(sample.text);
  } catch {
    throw new MarketError(`${label} is not plain JSON (comments?); edit it by hand.`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc))
    throw new MarketError(`${label} is not a JSON object.`);
  return { file, label, doc: doc as Doc, digest: sample.digest };
}

const entriesOf = (doc: Doc, key: string): Entries => {
  const found = doc[key];
  return found && typeof found === "object" && !Array.isArray(found) ? (found as Entries) : {};
};

/** The config-file entry for a launch; secret values are never part of it, only the names of variables. */
export function entryOf(launch: Launch, needs: readonly Need[]): Entries {
  if (launch.kind === "http") return { type: "http", url: launch.url };
  const env = needs.filter((need) => need.kind === "env");
  return {
    command: launch.command,
    args: [...launch.args],
    ...(env.length === 0 ? {} : { env: Object.fromEntries(env.map((need) => [need.name, ""])) }),
  };
}

/** What an install would do, in words and bytes, before anything is asked of the host. */
export interface Plan {
  readonly key: string;
  readonly replaces: boolean;
  /** The entry exactly as it will be written. */
  readonly entry: Entries;
  readonly next: string;
  readonly loaded: Loaded;
}

export function planInstall(loaded: Loaded, server: Server): Plan {
  if (!server.launch) throw new MarketError(server.blocked || "This server cannot be installed.");
  const key = keyOf(server.name);
  const entry = entryOf(server.launch, server.needs);
  const live = entriesOf(loaded.doc, LIVE);
  const parked = without(entriesOf(loaded.doc, PARKED), key);
  return {
    key,
    replaces: Object.hasOwn(live, key) || Object.hasOwn(entriesOf(loaded.doc, PARKED), key),
    entry,
    next: serialize(loaded, { ...live, [key]: entry }, parked),
    loaded,
  };
}
const without = (entries: Entries, key: string): Entries =>
  Object.fromEntries(Object.entries(entries).filter(([one]) => one !== key));

function serialize(loaded: Loaded, live: Entries, parked: Entries): string {
  const doc: Doc = { ...without(loaded.doc, PARKED), [LIVE]: live };
  if (Object.keys(parked).length > 0) doc[PARKED] = parked;
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  if (Buffer.byteLength(text) > WRITE_LIMIT)
    throw new MarketError(
      `The result is over ${WRITE_LIMIT / 1024} KiB, the most one approved write holds.`,
    );
  return text;
}

export type Change = "on" | "off" | "rm";

/** The file text after switching a server on or off or removing it. */
export function planChange(loaded: Loaded, change: Change, key: string): string {
  const live = entriesOf(loaded.doc, LIVE);
  const parked = entriesOf(loaded.doc, PARKED);
  const source = change === "on" ? parked : live;
  if (key === "__proto__" || !Object.hasOwn(source, key))
    throw new MarketError(`${key} is no longer in ${loaded.label}.`);
  const entry = source[key];
  const nextLive = without(live, key);
  const nextParked = without(parked, key);
  if (change === "on") nextLive[key] = entry;
  if (change === "off") nextParked[key] = entry;
  return serialize(loaded, nextLive, nextParked);
}

export interface Installed {
  readonly key: string;
  readonly enabled: boolean;
  /** What it runs or where it connects, as written. */
  readonly summary: string;
}

export function installedIn(doc: Doc): Installed[] {
  const row =
    (enabled: boolean) =>
    (pair: [string, unknown]): Installed => {
      const entry = (pair[1] ?? {}) as Record<string, unknown>;
      const args = Array.isArray(entry["args"]) ? entry["args"].map(String) : [];
      const summary =
        typeof entry["url"] === "string"
          ? entry["url"]
          : [entry["command"], ...args].filter((one) => typeof one === "string").join(" ");
      return { key: pair[0], enabled, summary };
    };
  return [
    ...Object.entries(entriesOf(doc, LIVE)).map(row(true)),
    ...Object.entries(entriesOf(doc, PARKED)).map(row(false)),
  ];
}
