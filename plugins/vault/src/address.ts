import { pageAddressText, type AddressRequest } from "@synthryn/sypi/sdk/addresses";
import { VaultError, type Index, type Note, type Vault } from "./vault.ts";

const NOTE_OPS = ["outline", "backlinks", "links", "tags", "properties", "tasks", "wordcount"];
const VAULT_OPS = [
  "search",
  "tags",
  "tag",
  "tasks",
  "orphans",
  "unresolved",
  "daily",
  "recents",
  "properties",
];
const USAGE = [
  "Markdown note vaults (folders named in the package settings):",
  "@vault  the vaults; @vault/<vault>  its notes; @vault/<vault>/<folder>  notes in a folder",
  "@vault/<vault>/<note>  read a note (with or without .md)",
  `@vault/<vault>/<note>?op=outline|backlinks|links|tags|properties|tasks|wordcount`,
  "@vault/<vault>?op=search&q=<words> | tags | tag&name=<tag> | tasks[&status=open|done|all] | orphans | unresolved | daily[&date=YYYY-MM-DD] | recents | properties[&key=<name>]; lists take &limit=<n>",
  "Write a note with the vault's write tool: @vault/<vault>/<note> replaces or creates it inside the vault.",
].join("\n");

const stamp = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const show = (value: string | string[]) => (Array.isArray(value) ? value.join(", ") : value);

function limitOf(query: URLSearchParams, fallback: number): number {
  const given = query.get("limit");
  if (given === null) return fallback;
  const n = Number(given);
  if (!Number.isSafeInteger(n) || n < 1)
    throw new VaultError("limit must be a positive whole number");
  return n;
}

/** Rows cut to `limit`, with a line saying how many were left out. */
const rows = (all: string[], limit: number) => [
  ...all.slice(0, limit),
  ...(all.length > limit ? [`(${all.length - limit} more; raise &limit=)`] : []),
];

function noteOp(note: Note, index: Index | undefined, op: string, vault: Vault): string {
  switch (op) {
    case "outline":
      return (
        note.headings
          .map((h) => `${"  ".repeat(h.level - 1)}${h.text} (line ${h.line})`)
          .join("\n") || "No headings."
      );
    case "properties": {
      const entries = Object.entries(note.properties);
      return (
        entries.map(([key, value]) => `${key}: ${show(value)}`).join("\n") ||
        "No properties (front matter)."
      );
    }
    case "tags":
      return note.tags.map((tag) => `#${tag}`).join("\n") || "No tags.";
    case "tasks":
      return (
        note.tasks.map((t) => `line ${t.line}: [${t.done ? "x" : " "}] ${t.text}`).join("\n") ||
        "No tasks."
      );
    case "wordcount": {
      const body = note.text.split(/\r?\n/u).slice(note.bodyStart).join("\n");
      const words = body.split(/\s+/u).filter(Boolean).length;
      return `${words} words, ${body.length} characters, ${body === "" ? 0 : body.split("\n").length} lines`;
    }
    case "links": {
      const links = index?.links.get(note.path) ?? [];
      return (
        links.map((l) => `line ${l.line}: ${l.target} -> ${l.to ?? "(unresolved)"}`).join("\n") ||
        "No links."
      );
    }
    default: {
      const back = index?.backlinks.get(note.path) ?? [];
      return (
        back.map((b) => `${b.from}:${b.line}`).join("\n") ||
        `No notes in ${vault.name} link to ${note.path}.`
      );
    }
  }
}

function vaultOp(
  vault: Vault,
  op: string,
  query: URLSearchParams,
  daily: string,
  today: Date,
): string {
  const limit = limitOf(query, 50);
  if (op === "daily") {
    const date = query.get("date") ?? stamp(today);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) throw new VaultError("date must be YYYY-MM-DD");
    const path = `${daily === "" ? "" : `${daily}/`}${date}.md`;
    return vault.locate(path) === undefined
      ? `No daily note for ${date}; it would be ${vault.name}/${path}. Write that address to create it.`
      : `${vault.name}/${path}\n\n${vault.read(path).text}`;
  }
  const index = vault.index();
  const notes = index.notes;
  const cut = index.cut
    ? ["(the vault has more notes than the limit; only the first ones are searched)"]
    : [];
  let lines: string[];
  switch (op) {
    case "search": {
      const q = query.get("q") ?? "";
      const terms = q.toLowerCase().split(/\s+/u).filter(Boolean);
      if (terms.length === 0) throw new VaultError("search needs ?op=search&q=<words>");
      lines = notes.flatMap((note) => {
        const lower = note.text.toLowerCase();
        if (!terms.every((term) => lower.includes(term) || note.path.toLowerCase().includes(term)))
          return [];
        const at = note.text
          .split(/\r?\n/u)
          .findIndex((line) => terms.some((t) => line.toLowerCase().includes(t)));
        const line = at < 0 ? "" : (note.text.split(/\r?\n/u)[at] ?? "").trim().slice(0, 160);
        return [`${note.path}${at < 0 ? "" : `:${at + 1}`}  ${line}`];
      });
      break;
    }
    case "tags": {
      const counts = new Map<string, number>();
      for (const note of notes)
        for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      lines = [...counts]
        .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([tag, n]) => `#${tag}  ${n}`);
      break;
    }
    case "tag": {
      const name = (query.get("name") ?? "").replace(/^#/u, "").toLowerCase();
      if (name === "") throw new VaultError("tag needs ?op=tag&name=<tag>");
      lines = notes
        .filter((note) =>
          note.tags.some(
            (tag) => tag.toLowerCase() === name || tag.toLowerCase().startsWith(`${name}/`),
          ),
        )
        .map((note) => note.path);
      break;
    }
    case "tasks": {
      const status = query.get("status") ?? "open";
      if (!["open", "done", "all"].includes(status))
        throw new VaultError("status is open, done or all");
      lines = notes.flatMap((note) =>
        note.tasks
          .filter((t) => status === "all" || (status === "done") === t.done)
          .map((t) => `${note.path}:${t.line}  [${t.done ? "x" : " "}] ${t.text}`),
      );
      break;
    }
    case "orphans":
      lines = notes.filter((note) => !index.backlinks.has(note.path)).map((note) => note.path);
      break;
    case "unresolved":
      lines = notes.flatMap((note) =>
        (index.links.get(note.path) ?? [])
          .filter((l) => l.to === undefined)
          .map((l) => `${l.target}  <- ${note.path}:${l.line}`),
      );
      break;
    case "recents":
      lines = notes
        .toSorted((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
        .map((note) => `${new Date(note.mtimeMs).toISOString()}  ${note.path}`);
      break;
    default: {
      const key = query.get("key");
      if (key === null) {
        const counts = new Map<string, number>();
        for (const note of notes)
          for (const k of Object.keys(note.properties)) counts.set(k, (counts.get(k) ?? 0) + 1);
        lines = [...counts]
          .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([k, n]) => `${k}  ${n}`);
      } else
        lines = notes.flatMap((note) => {
          const value = note.properties[key];
          return value === undefined ? [] : [`${note.path}  ${show(value)}`];
        });
    }
  }
  const heading = `${lines.length} ${op === "recents" ? "notes" : "results"} in ${vault.name} (${op})`;
  return [heading, ...rows(lines, op === "recents" ? limitOf(query, 10) : limit), ...cut].join(
    "\n",
  );
}

function listing(vault: Vault, folder: string, limit: number): string {
  const { notes, folders } = vault.paths(folder);
  return [
    `${vault.name}/${folder}: ${notes.length} notes, ${folders.length} folders here`,
    ...rows([...folders.map((f) => `${f}/`), ...notes], limit),
  ].join("\n");
}

export interface Opened {
  readonly vaults: readonly Vault[];
  readonly missing: readonly string[];
  readonly dailyFolder: string;
}

/** `@vault/...`: the vaults, their notes and what can be asked of them, read-only; paged with `?offset=`. */
export function readAddress(request: AddressRequest, opened: Opened, today: Date): string {
  return pageAddressText(readWhole(request, opened, today), request.query);
}

function readWhole(request: AddressRequest, opened: Opened, today: Date): string {
  const parts = request.path.split("/").filter((part) => part !== "");
  const names = opened.vaults.map((v) => v.name);
  if (parts.length === 0)
    return [
      opened.vaults.length === 0
        ? "No vaults are set. Name Markdown folders under `vaults` in the vault package settings."
        : `Vaults: ${names.join(", ")}`,
      ...opened.missing.map((folder) => `(missing folder ${folder})`),
      "",
      USAGE,
    ].join("\n");
  const [name, ...rest] = parts;
  const vault = opened.vaults.find((v) => v.name === name);
  if (!vault) throw new VaultError(`No vault ${name}; vaults: ${names.join(", ") || "none set"}.`);
  const query = new URLSearchParams(request.query);
  const op = query.get("op");
  if (rest.length === 0) {
    if (op === null) return listing(vault, "", limitOf(query, 200));
    if (!VAULT_OPS.includes(op))
      throw new VaultError(`op for a vault is one of ${VAULT_OPS.join(", ")}`);
    return vaultOp(vault, op, query, opened.dailyFolder, today);
  }
  const relative = rest.join("/");
  const note = vault.locate(relative);
  if (note === undefined) {
    vault.inside(relative);
    try {
      return listing(vault, relative, limitOf(query, 200));
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError(`No note ${relative} in the ${vault.name} vault.`);
    }
  }
  if (op === null) return vault.read(note).text;
  if (!NOTE_OPS.includes(op))
    throw new VaultError(`op for a note is one of ${NOTE_OPS.join(", ")}`);
  const index = op === "backlinks" || op === "links" ? vault.index() : undefined;
  return noteOp(vault.read(note), index, op, vault);
}

/** The notes of every vault as `@vault/<vault>/<note>` entries, for completion and container search. */
export function listAddress(opened: Opened): { entries: { path: string; detail: string }[] } {
  const entries: { path: string; detail: string }[] = [];
  for (const vault of opened.vaults)
    for (const note of vault.noteNames(500 - entries.length))
      entries.push({ path: `${vault.name}/${note}`, detail: "note" });
  return { entries };
}
