import { lstat, open, readdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { parseMcpServerSetting, type McpServerSetting } from "../mcp/settings.ts";
import { parseSkillInstructions } from "../skills/discovery.ts";
import { parsePortableCoreProfile, type PortableCoreProfile } from "./import-export.ts";
import { redactSensitiveText } from "../commands/command-review.ts";

export interface ExternalImportPreview {
  readonly document: PortableCoreProfile;
  readonly servers: readonly McpServerSetting[];
  readonly mapped: readonly string[];
  readonly unsupported: readonly string[];
  readonly secretReferences: readonly string[];
}
const secretKey = /(?:key|token|secret|password|authorization|credential)/iu;
const secretText = { test: (text: string) => redactSensitiveText(text).changed };
function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${field}: use a JSON object.`);
  return value as Record<string, unknown>;
}
async function readSource(path: string): Promise<string> {
  let info;
  try {
    info = await lstat(path);
  } catch {
    throw new TypeError("source: choose a readable regular UTF-8 file.");
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1_048_576)
    throw new TypeError("source: choose a regular UTF-8 file at most 1 MiB, not a symbolic link.");
  let file;
  try {
    file = await open(path, "r");
  } catch {
    throw new TypeError("source: choose a readable regular UTF-8 file.");
  }
  try {
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

/** Reads selected offline formats only; no commands, configuration writes or source edits. */
export async function previewExternalImport(path: string): Promise<ExternalImportPreview> {
  const mapped: string[] = [],
    unsupported: string[] = [],
    secretReferences: string[] = [];
  const servers: McpServerSetting[] = [];
  const texts: string[] = [];
  const instructions = (text: string, field: string) => {
    if (secretText.test(text)) {
      secretReferences.push(
        `${field}: secret-like content omitted; configure credentials separately`,
      );
    } else {
      texts.push(text);
      mapped.push(`${field} → instructions.text (independent text copy)`);
    }
  };
  let info;
  try {
    info = await lstat(path);
  } catch {
    throw new TypeError(
      "source: choose a readable instruction file, MCP JSON file or skills directory.",
    );
  }
  if (info.isDirectory() && !info.isSymbolicLink()) {
    const entries = await readdir(path, { withFileTypes: true });
    if (entries.length > 256)
      throw new TypeError("skills: select a directory with at most 256 entries.");
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        unsupported.push(`skills/${entry.name}: not a skill directory`);
        continue;
      }
      const source = await readSource(join(path, entry.name, "SKILL.md"));
      const body = parseSkillInstructions(source, entry.name);
      if (body === undefined)
        throw new TypeError(
          `skills/${entry.name}/SKILL.md: add valid YAML name (matching the directory) and description frontmatter before the instruction body.`,
        );
      instructions(body, `skills/${entry.name}/SKILL.md`);
      if (secretText.test(source))
        secretReferences.push(
          `skills/${entry.name}/SKILL.md: credential-like metadata is not imported`,
        );
      unsupported.push(
        `skills/${entry.name}: scripts, assets and tool permissions are not imported; metadata is not imported; skill text becomes instructions`,
      );
    }
  } else if (extname(path).toLowerCase() === ".json") {
    const source = await readSource(path);
    let decoded: unknown;
    try {
      decoded = JSON.parse(source);
    } catch {
      throw new TypeError("source JSON: fix JSON syntax in a separate copy, then preview again.");
    }
    const root = record(decoded, "source");
    const configs = record(root["mcpServers"], "mcpServers");
    if (Object.keys(configs).length > 128)
      throw new TypeError("mcpServers: keep at most 128 servers.");
    for (const key of Object.keys(root)) if (key !== "mcpServers") unsupported.push(key);
    for (const [id, raw] of Object.entries(configs)) {
      const field = `mcpServers.${id}`;
      const config = record(raw, field);
      const privateValues = Object.entries(config).flatMap(([key, value]) =>
        key === "env" || key === "headers"
          ? Object.values(record(value, `${field}.${key}`)).filter(
              (item): item is string => typeof item === "string" && item.length > 0,
            )
          : secretKey.test(key) && typeof value === "string" && value.length > 0
            ? [value]
            : [],
      );
      let sensitive = false;
      for (const [key, value] of Object.entries(config)) {
        if (key === "env" || key === "headers") {
          for (const reference of Object.keys(record(value, `${field}.${key}`)))
            secretReferences.push(`${field}.${key}.${reference}: referenced only, never imported`);
        } else if (secretKey.test(key))
          secretReferences.push(`${field}.${key}: referenced only, never imported`);
        else if (!["command", "args", "url"].includes(key)) unsupported.push(`${field}.${key}`);
        if (["command", "args", "url"].includes(key)) {
          const encoded = JSON.stringify(value);
          if (
            secretText.test(encoded) ||
            privateValues.some((secret) => encoded.includes(secret)) ||
            (key === "args" &&
              Array.isArray(value) &&
              value.some((arg: unknown) => typeof arg === "string" && secretKey.test(arg)))
          )
            sensitive = true;
        }
      }
      if (sensitive) {
        secretReferences.push(`${field}: secret-like transport omitted; configure it separately`);
        continue;
      }
      try {
        if (typeof config["url"] === "string") {
          const url = new URL(config["url"]);
          if (url.search || url.hash || url.username || url.password) {
            secretReferences.push(`${field}.url: credential-bearing URL omitted`);
            continue;
          }
        }
        const server = parseMcpServerSetting({
          id,
          name: id,
          enabled: false,
          transport:
            config["url"] === undefined
              ? { kind: "stdio", command: config["command"], argv: config["args"] ?? [] }
              : { kind: "remote", url: config["url"] },
        });
        servers.push(server);
        mapped.push(`${field} → profile MCP server (disabled; enable separately after review)`);
      } catch {
        unsupported.push(
          `${field}: use a valid server ID and an absolute command with string args, or an HTTP(S) URL without credentials`,
        );
      }
    }
  } else {
    instructions(await readSource(path), "instruction file");
  }
  const document = parsePortableCoreProfile({
    format: "sypi-core-profile",
    version: 1,
    appearance: { theme: "dark" },
    instructions: { text: texts.join("\n\n") },
    skills: {},
  });
  return { document, servers, mapped, unsupported, secretReferences };
}
