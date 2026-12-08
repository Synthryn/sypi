import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A tree-sitter grammar compiled to WebAssembly. Nothing here ships in the package: a grammar is
 * fetched from `url` after the person agrees, checked against `sha256` and kept in the data folder.
 */
export interface Grammar {
  name: string;
  aliases: string[];
  extensions: string[];
  /** File name in the cache. */
  file: string;
  url: string;
  sha256: string;
  bytes: number;
}

// The tree-sitter-wasms npm release 0.1.13 (immutable on the registry) and the grammar projects'
// own release assets; the checksums were taken from those files.
const WASMS = "https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out";
const RELEASE = "https://github.com/tree-sitter-grammars";
const wasms = (name: string) => ({
  file: `tree-sitter-${name}.wasm`,
  url: `${WASMS}/tree-sitter-${name}.wasm`,
});
const release = (name: string, tag: string) => ({
  file: `tree-sitter-${name}.wasm`,
  url: `${RELEASE}/tree-sitter-${name}/releases/download/${tag}/tree-sitter-${name}.wasm`,
});

export const GRAMMARS: readonly Grammar[] = [
  {
    name: "python",
    aliases: ["py"],
    extensions: [".py", ".pyi"],
    ...wasms("python"),
    sha256: "9056d0fb0c337810d019fae350e8167786119da98f0f282aceae7ab89ee8253b",
    bytes: 476105,
  },
  {
    name: "go",
    aliases: ["golang"],
    extensions: [".go"],
    ...wasms("go"),
    sha256: "9963ca89b616eaf04b08a43bc1fb0f07b85395bec313330851f1f1ead2f755b6",
    bytes: 235957,
  },
  {
    name: "rust",
    aliases: ["rs"],
    extensions: [".rs"],
    ...wasms("rust"),
    sha256: "4409921a70d0aa5bec7d1d7ce809a557a8ee1cf6ace901e3ac6a76e62cfea903",
    bytes: 818756,
  },
  {
    name: "java",
    aliases: [],
    extensions: [".java"],
    ...wasms("java"),
    sha256: "637aac4415fb39a211a4f4292d63c66b5ce9c32fa2cd35464af4f681d91b9a1f",
    bytes: 430239,
  },
  {
    name: "c",
    aliases: [],
    extensions: [".c", ".h"],
    ...wasms("c"),
    sha256: "056b25072382f72deee2c64ec238ffc4bb8cf42844ef21502c0e70f03a8a0d66",
    bytes: 792959,
  },
  {
    name: "cpp",
    aliases: ["c++", "cxx"],
    extensions: [".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"],
    ...wasms("cpp"),
    sha256: "f6afdf53bfd6de76557bb7edb624a3a3869e14d9a83b78433f93617ecee42527",
    bytes: 4662978,
  },
  {
    name: "bash",
    aliases: ["sh", "shell"],
    extensions: [".sh", ".bash"],
    ...wasms("bash"),
    sha256: "807dcdb1380a59befb112ed8fbd3d3872c7fadaf5903a769282b50973b30696d",
    bytes: 1400214,
  },
  {
    name: "json",
    aliases: [],
    extensions: [".json"],
    ...wasms("json"),
    sha256: "fdb5219abe058369e16897aaa11eecf47ef4f546752c3ddbac339cdd89e1e667",
    bytes: 5961,
  },
  {
    name: "yaml",
    aliases: ["yml"],
    extensions: [".yaml", ".yml"],
    ...release("yaml", "v0.7.2"),
    sha256: "0a0e5ebcfeb0b2bf272d071396eeed107b2c4b2617b69d5959b13f78b357a4d6",
    bytes: 189197,
  },
  {
    name: "toml",
    aliases: [],
    extensions: [".toml"],
    ...release("toml", "v0.7.0"),
    sha256: "1ac6a83826c35a68857f8325e00c78f6bcbef4eb6db3931a6cf3041f76e5e09f",
    bytes: 24040,
  },
  {
    name: "css",
    aliases: [],
    extensions: [".css"],
    ...wasms("css"),
    sha256: "5fc615467b1b98420ed7517e5bf9e1f88468132dd903d842dfb13714f6a1cb0c",
    bytes: 98133,
  },
  {
    name: "html",
    aliases: [],
    extensions: [".html", ".htm"],
    ...wasms("html"),
    sha256: "11b3405c1543fb012f5ed7f8ee73125076dce8b168301e1e787e4c717da6b456",
    bytes: 18468,
  },
  {
    name: "markdown",
    aliases: ["md"],
    extensions: [".md", ".markdown"],
    ...release("markdown", "v0.5.4"),
    sha256: "16180dbb66f40dcb540fc76075f35f528b6686b7c8db0aaacb3b55d1a1098f26",
    bytes: 388363,
  },
];

export const GRAMMAR_NAMES = GRAMMARS.map((grammar) => grammar.name);

export function grammarOf(name: string | undefined): Grammar | undefined {
  const key = name?.toLowerCase();
  return GRAMMARS.find((grammar) => grammar.name === key || grammar.aliases.includes(key ?? ""));
}

/** `maxBytes` bounds how much of the answer may be read. */
export type Fetcher = (url: string, signal?: AbortSignal, maxBytes?: number) => Promise<Uint8Array>;
/** Asked before a download; resolves to the person's answer. */
export type GrammarConsent = (grammar: Grammar) => Promise<boolean>;

const MAX_ABOVE = 1024;

/** Plain `fetch` that refuses an answer other than 200 and stops reading once it passes `maxBytes`. */
export const defaultFetch: Fetcher = async (url, signal, maxBytes = Infinity) => {
  const response = await fetch(url, { redirect: "follow", ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const tooBig = () => new Error(`${url}: answer is larger than ${maxBytes} bytes`);
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw tooBig();
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body?.getReader();
  for (;;) {
    const part = await reader?.read();
    if (!part || part.done) break;
    total += part.value.length;
    if (total > maxBytes) {
      await reader?.cancel();
      throw tooBig();
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks);
};

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export interface GrammarStore {
  /** Folder the grammars are kept in; none when the host gave the package no data directory. */
  directory: string | undefined;
  fetch?: Fetcher;
  ask?: GrammarConsent;
}

/**
 * The bytes of `grammar` from the cache, downloaded first when the person agrees. A file whose
 * checksum is not the pinned one is never used and a download that does not match is never saved.
 */
export async function grammarBytes(
  grammar: Grammar,
  store: GrammarStore,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!store.directory)
    throw new Error(
      `Unavailable: the ${grammar.name} grammar needs the package's data folder, which the host did not provide`,
    );
  const path = join(store.directory, grammar.file);
  if (existsSync(path)) {
    const cached = readFileSync(path);
    if (sha256(cached) === grammar.sha256) return cached;
    rmSync(path, { force: true });
  }
  if (!store.ask)
    throw new Error(
      `Consent required: the ${grammar.name} grammar (${grammar.url}) is downloaded only after you agree; use a code tool (it asks)`,
    );
  if (!(await store.ask(grammar)))
    throw new Error(`Declined: the ${grammar.name} grammar was not downloaded`);
  const data = await (store.fetch ?? defaultFetch)(grammar.url, signal, grammar.bytes + MAX_ABOVE);
  if (data.length > grammar.bytes + MAX_ABOVE || sha256(data) !== grammar.sha256)
    throw new Error(
      `Refused: ${grammar.url} is not the pinned ${grammar.name} grammar (checksum mismatch); nothing was saved`,
    );
  mkdirSync(store.directory, { recursive: true });
  const part = `${path}.${process.pid}.part`;
  writeFileSync(part, data);
  renameSync(part, path);
  return data;
}
