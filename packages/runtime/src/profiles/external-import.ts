import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse as parseToml } from "smol-toml";
import { isAlias, isCollection, isPair, parseAllDocuments, visit as visitYaml } from "yaml";
import { parseMcpServerSetting, type McpServerSetting } from "../mcp/settings.ts";
import { parseSkillInstructions } from "../skills/discovery.ts";
import { parsePortableCoreProfile, type PortableCoreProfile } from "./import-export.ts";
import { redactStructured } from "../redaction/structured.ts";

export interface ExternalImportPreview {
  readonly document: PortableCoreProfile;
  readonly servers: readonly McpServerSetting[];
  readonly mapped: readonly string[];
  readonly unsupported: readonly string[];
  readonly secretReferences: readonly string[];
}
const secretKey = /(?:key|token|secret|password|authorization|credential)/iu;
const secretText = { test: (text: string) => redactStructured(text).changed };
const sourceLabel = (field: string) => redactStructured(field).value;
const normalizeSecret = (value: string) => value.trim().replace(/\s+/gu, " ");
function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${field}: use a JSON object.`);
  return value as Record<string, unknown>;
}

/**
 * A collected secret. Values from credential-named fields, headers and URL credentials
 * (`credential`) are matched as substrings from 4 characters; other environment values
 * only exactly, or as substrings from 8 characters, so `DEBUG=1` cannot drop `--port 1234`.
 */
interface CollectedSecret {
  readonly value: string;
  readonly credential: boolean;
}

function secretMatches(text: string, secret: CollectedSecret): boolean {
  if (normalizeSecret(text) === secret.value) return true;
  return secret.value.length >= (secret.credential ? 4 : 8) && text.includes(secret.value);
}

function collectSecrets(root: Record<string, unknown>): CollectedSecret[] {
  const secrets = new Map<string, boolean>();
  let fromCredentialField = false;
  const add = (value: string) => {
    for (const candidate of [value, normalizeSecret(value)])
      if (candidate)
        secrets.set(candidate, (secrets.get(candidate) ?? false) || fromCredentialField);
  };
  const visit = (value: unknown, sensitive: boolean, named: boolean, depth: number) => {
    if (depth > 32) throw new TypeError("source JSON: keep nesting at most 32 levels.");
    if (typeof value === "string") {
      fromCredentialField = named;
      if (sensitive) {
        add(value);
        const normalized = normalizeSecret(value);
        const credential = /^[A-Za-z][A-Za-z0-9_-]*\s+(\S+)$/u.exec(normalized)?.[1];
        if (credential) {
          add(credential);
          if (/^Basic\s/iu.test(normalized)) {
            const decoded = Buffer.from(credential, "base64").toString("utf8");
            const colon = decoded.indexOf(":");
            if (colon >= 0) {
              add(decoded.slice(0, colon));
              add(decoded.slice(colon + 1));
            }
          }
        }
        const assignment = /^[A-Za-z_][A-Za-z0-9_]*=(.*)$/su.exec(value)?.[1];
        if (assignment) add(assignment.replace(/^(['"])(.*)\1$/su, "$2"));
      }
      try {
        const url = new URL(value);
        fromCredentialField = true;
        for (const component of [url.username, url.password]) {
          add(component);
          try {
            add(decodeURIComponent(component));
          } catch {
            // Keep the encoded component when percent escapes are malformed.
          }
        }
        for (const [key, component] of url.searchParams)
          if (secretKey.test(key) || /^(?:auth|access|signature|sig)$/iu.test(key)) add(component);
      } catch {
        // Non-URL settings have no URL credential components.
      }
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value))
        visit(
          child,
          sensitive || secretKey.test(key) || key === "env" || key === "headers",
          named || secretKey.test(key) || key === "headers",
          depth + 1,
        );
    }
  };
  visit(root, false, false, 0);
  return [...secrets]
    .map(([value, isCredential]) => ({ value, credential: isCredential }))
    .toSorted((a, b) => b.value.length - a.value.length);
}

function scrubSecrets(
  text: string,
  secrets: readonly CollectedSecret[],
  reference = false,
): string {
  for (const secret of secrets)
    if (normalizeSecret(text) === secret.value) text = "[credential omitted]";
    else if (secretMatches(text, secret))
      text = text.replaceAll(secret.value, "[credential omitted]");
  return reference ? text : redactStructured(text).value;
}

function containsSecret(value: unknown, secrets: readonly CollectedSecret[]): boolean {
  if (typeof value === "string") {
    const normalized = normalizeSecret(value);
    return (
      secretText.test(value) ||
      secrets.some((secret) => secretMatches(value, secret) || secretMatches(normalized, secret))
    );
  }
  if (value && typeof value === "object")
    return Object.values(value).some((child) => containsSecret(child, secrets));
  return false;
}

function previewSettings(
  root: Record<string, unknown>,
  mapped: string[],
  unsupported: string[],
  secretReferences: string[],
  secrets: CollectedSecret[],
): { known: Set<string>; secrets: CollectedSecret[] } {
  const known = new Set<string>(["mcpServers"]);
  const visit = (value: unknown, field: string, depth: number) => {
    if (depth > 32) throw new TypeError("source JSON: keep nesting at most 32 levels.");
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      const path = field ? `${field}.${key}` : key;
      if (secretKey.test(key) || key === "env" || key === "headers") {
        if (!path.startsWith("mcpServers."))
          secretReferences.push(
            `${sourceLabel(path)}: key present: requires explicit import into the credential store; use Provider login → API key → Save API key separately`,
          );
      } else visit(child, path, depth + 1);
    }
  };
  visit(root, "", 0);
  const safe = (value: unknown): value is string =>
    typeof value === "string" && !containsSecret(value, secrets);
  const proposal = (field: string, value: unknown) => {
    if (safe(value))
      mapped.push(`${field} → ${value} (preview only; configure separately, not imported)`);
    else unsupported.push(`${field}: invalid or credential-bearing value omitted`);
  };
  if (Object.hasOwn(root, "model")) {
    known.add("model");
    proposal("model", root["model"]);
  }
  // Structural provider options are review-only proposals.
  if (Object.hasOwn(root, "provider")) {
    known.add("provider");
    for (const [id, raw] of Object.entries(record(root["provider"], "provider"))) {
      const field = `provider.${id}`;
      const provider = record(raw, "provider definition");
      for (const [key, value] of Object.entries(provider)) {
        if (key === "options") {
          for (const [option, setting] of Object.entries(record(value, "provider options"))) {
            const name = `${field}.options.${option}`;
            if (option === "baseURL") {
              try {
                if (!safe(setting)) throw new TypeError("private URL");
                const url = new URL(setting);
                if (
                  !["http:", "https:"].includes(url.protocol) ||
                  url.username ||
                  url.password ||
                  url.search ||
                  url.hash
                )
                  throw new TypeError("private URL");
                proposal(name, setting);
              } catch {
                unsupported.push(`${name}: invalid or credential-bearing URL omitted`);
              }
            } else if (!secretKey.test(option)) unsupported.push(name);
          }
        } else if (!secretKey.test(key)) unsupported.push(`${field}.${key}`);
      }
    }
  }
  // These are inert review descriptions, never grants, executable hooks or active agents.
  for (const key of ["permissions", "permission", "hooks", "agents", "agent"]) {
    if (!Object.hasOwn(root, key)) continue;
    known.add(key);
    const values = record(root[key], key);
    for (const [name, value] of Object.entries(values)) {
      const field = `${key}.${name}`;
      const kind =
        key === "hooks"
          ? "hook (never executed)"
          : key.startsWith("agent")
            ? "agent definition"
            : "permission request (not a grant)";
      mapped.push(`${field} → inactive ${kind}; configure separately`);
      if (key === "permissions" && Array.isArray(value)) {
        for (const [index, item] of value.entries()) proposal(`${field}.${index}`, item);
        continue;
      }
      if (value && typeof value === "object") {
        for (const [nested, setting] of Object.entries(value)) {
          if (key !== "hooks" && ["model", "description", "prompt"].includes(nested))
            proposal(`${field}.${nested}`, setting);
          else unsupported.push(`${field}.${nested}`);
        }
      } else if (key === "permission" && ["allow", "ask", "deny"].includes(String(value)))
        proposal(field, value);
      else unsupported.push(`${field}: source value not imported`);
    }
  }
  for (const key of Object.keys(root))
    if (secretKey.test(key) || key === "env" || key === "headers") known.add(key);
  return { known, secrets };
}
interface ImportSource {
  readonly root: string;
  readonly relativePath: string;
}

async function checkImportPath(source: ImportSource): Promise<string> {
  let current = source.root;
  for (const part of source.relativePath.split("/")) {
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new TypeError("source: linked or non-directory parent refused.");
    current = join(current, part);
  }
  const canonical = await realpath(current);
  const within = relative(await realpath(source.root), canonical);
  if (isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`))
    throw new TypeError("source: path outside the selected root refused.");
  return canonical;
}

export async function readSource(path: string, source?: ImportSource): Promise<string> {
  let info;
  try {
    if (source) await checkImportPath(source);
    info = await lstat(path);
  } catch {
    throw new TypeError("source: choose a readable regular UTF-8 file.");
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1_048_576)
    throw new TypeError("source: choose a regular UTF-8 file at most 1 MiB, not a symbolic link.");
  let file;
  try {
    file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch {
    throw new TypeError("source: choose a readable regular UTF-8 file.");
  }
  try {
    const opened = await file.stat();
    if (
      !opened.isFile() ||
      opened.dev !== info.dev ||
      opened.ino !== info.ino ||
      opened.size > 1_048_576
    )
      throw new TypeError("source: choose an unchanged regular UTF-8 file at most 1 MiB.");
    if (source) {
      // Bind the post-open canonical path to this handle before reading any bytes.
      const canonical = await checkImportPath(source);
      const checked = await lstat(canonical);
      if (!checked.isFile() || checked.dev !== opened.dev || checked.ino !== opened.ino)
        throw new TypeError("source: changed path refused.");
    }
    const buffer = Buffer.allocUnsafe(1_048_577);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) return buffer.toString("utf8", 0, length);
      length += bytesRead;
    }
    throw new TypeError("source: choose a regular UTF-8 file at most 1 MiB.");
  } finally {
    await file.close();
  }
}

export interface ImportCandidate extends ImportSource {
  readonly product: string;
  readonly path: string;
  readonly shape: string;
  readonly version: string;
  readonly status: "ready" | "unknown" | "malformed" | "unsupported";
}

const importLocations = [
  ["Claude Code", "home", ".claude/settings.json"],
  ["Claude Code", "project", ".claude/settings.json"],
  ["Claude Code", "project", ".claude/settings.local.json"],
  ["Claude Code", "home", ".claude.json"],
  ["Codex", "home", ".codex/config.toml"],
  ["Codex", "project", ".codex/config.toml"],
  ["Pi", "home", ".pi/agent/settings.json"],
  ["Pi", "project", ".pi/settings.json"],
  ["Oh-My-Pi", "home", ".omp/agent/config.yml"],
  ["Oh-My-Pi", "home", ".omp/agent/config.yaml"],
  ["Oh-My-Pi", "home", ".omp/agent/settings.json"],
  ["Oh-My-Pi", "project", ".omp/config.yml"],
  ["Oh-My-Pi", "project", ".omp/settings.json"],
  ["OpenCode", "home", ".config/opencode/opencode.json"],
  ["OpenCode", "project", "opencode.json"],
  ["OpenCode", "project", "opencode.jsonc"],
  ["OpenCode", "project", ".opencode"],
] as const;

export function parseSettings(source: string, extension: string): Record<string, unknown> {
  if (extension === ".toml") {
    try {
      return record(parseToml(source), "source");
    } catch {
      throw new TypeError("source TOML: fix TOML syntax in a separate copy, then preview again.");
    }
  }
  if (extension === ".yml" || extension === ".yaml") {
    try {
      // Silent parsing suppresses the multiple-documents error, so require exactly one document.
      const documents = parseAllDocuments(source, {
        version: "1.2",
        schema: "core",
        uniqueKeys: true,
        strict: true,
        logLevel: "silent",
      });
      const document =
        Array.isArray(documents) && documents.length === 1 ? documents[0] : undefined;
      if (!document || document.errors.length || document.warnings.length)
        throw new Error("syntax");
      visitYaml(document, (_key, node, path) => {
        if (path.length > 64 || isAlias(node)) throw new Error("nesting or alias");
        if (isPair(node) && isCollection(node.key)) throw new Error("collection key");
      });
      return record(document.toJS({ maxAliasCount: 0 }), "source");
    } catch {
      throw new TypeError(
        "source YAML: use a mapping with scalar keys, at most 32 levels, without aliases or custom tags.",
      );
    }
  }
  try {
    return record(
      JSON.parse(extension === ".jsonc" ? stripJsonComments(source) : source),
      "source",
    );
  } catch {
    throw new TypeError("source JSON: fix JSON syntax in a separate copy, then preview again.");
  }
}

function stripJsonComments(source: string): string {
  let output = "",
    quoted = false;
  for (let index = 0; index < source.length; index++) {
    const char = source.charAt(index);
    if (quoted) {
      output += char;
      if (char === "\\") output += source[++index] ?? "";
      else if (char === '"') quoted = false;
    } else if (char === '"') {
      quoted = true;
      output += char;
    } else if (char === "/" && source[index + 1] === "/") {
      while (index + 1 < source.length && source[index + 1] !== "\n") index++;
      output += " ";
    } else if (char === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      if (end < 0) throw new Error("unterminated comment");
      index = end + 1;
      output += " ";
    } else output += char;
  }
  let result = "";
  quoted = false;
  for (let index = 0; index < output.length; index++) {
    const char = output.charAt(index);
    if (quoted) {
      result += char;
      if (char === "\\") result += output[++index] ?? "";
      else if (char === '"') quoted = false;
    } else {
      if (char === '"') quoted = true;
      if (char === ",") {
        let next = index + 1;
        while (next < output.length && /\s/u.test(output.charAt(next))) next++;
        if (output[next] === "}" || output[next] === "]") continue;
      }
      result += char;
    }
  }
  return result;
}

/** Only fixed paths beneath caller-selected roots; never enumerate or load executable resources. */
export async function discoverImportCandidates(roots: {
  home: string;
  project: string;
}): Promise<readonly ImportCandidate[]> {
  const candidates: ImportCandidate[] = [];
  const seen = new Set<string>();
  for (const [product, scope, location] of importLocations) {
    const path = join(roots[scope], location);
    const source = { root: resolve(roots[scope]), relativePath: location };
    if (seen.has(path)) continue;
    seen.add(path);
    // Reject linked parent directories as well as linked leaves; do not traverse resource trees.
    let current = roots[scope];
    try {
      for (const part of location.split("/")) {
        if ((await lstat(current)).isSymbolicLink()) throw new Error("linked parent");
        current = join(current, part);
      }
      await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      candidates.push({
        product,
        path,
        ...source,
        shape: "unreadable or linked path",
        version: "unknown",
        status: "unsupported",
      });
      continue;
    }
    const extension = extname(path).toLowerCase();
    let shape = extension.slice(1) || "resource directory";
    let version = "unversioned; shape only";
    let status: ImportCandidate["status"] = "ready";
    try {
      if (extension === ".toml" || !extension) {
        status = "unsupported";
        shape =
          extension === ".toml" ? "TOML; parser unavailable" : "resource directory; not scanned";
      } else {
        const root = parseSettings(await readSource(path, source), extension);
        collectSecrets(root);
        shape += " settings object";
        const keys = Object.keys(root);
        if (
          keys.length &&
          !keys.some((key) =>
            [
              "model",
              "defaultModel",
              "defaultProvider",
              "modelRoles",
              "theme",
              "permissions",
              "permission",
              "hooks",
              "mcpServers",
              "mcp",
              "provider",
              "projects",
              "$schema",
              "enabledModels",
              "compaction",
            ].includes(key),
          )
        ) {
          shape = "unknown settings object";
          status = "unknown";
        }
        if (Object.hasOwn(root, "version") || Object.hasOwn(root, "formatVersion")) {
          version = "unknown explicit version";
          status = "unknown";
        }
      }
    } catch {
      status = "malformed";
      shape = "unreadable, unsafe or malformed settings";
      version = "unknown";
    }
    candidates.push({ product, path, ...source, shape, version, status });
  }
  return candidates;
}

export async function previewImportCandidate(
  candidate: ImportCandidate,
): Promise<ExternalImportPreview> {
  if (candidate.status !== "ready")
    throw new TypeError(
      `${candidate.shape} · ${candidate.version}. No settings translated. Source unchanged.`,
    );
  return previewExternalImport(join(candidate.root, candidate.relativePath), candidate);
}

/** Reads selected offline formats only; no commands, configuration writes or source edits. */
export async function previewExternalImport(
  path: string,
  discovered?: ImportSource,
): Promise<ExternalImportPreview> {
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
  if (discovered && !info.isFile()) throw new TypeError("source: choose a regular settings file.");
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
  } else if ([".json", ".jsonc", ".yml", ".yaml", ".toml"].includes(extname(path).toLowerCase())) {
    const source = await readSource(path, discovered);
    const root = parseSettings(source, extname(path).toLowerCase());
    if (discovered && (Object.hasOwn(root, "version") || Object.hasOwn(root, "formatVersion")))
      throw new TypeError("source: unknown explicit version; no settings translated.");
    translateSettings(root, mapped, unsupported, secretReferences, servers);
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

/** Maps a settings object's MCP servers and reports the rest; servers arrive disabled, secrets scrubbed. */
export function translateSettings(
  root: Record<string, unknown>,
  mapped: string[],
  unsupported: string[],
  secretReferences: string[],
  servers: McpServerSetting[],
): void {
  const secrets = collectSecrets(root);
  try {
    const { known } = previewSettings(root, mapped, unsupported, secretReferences, secrets);
    const configs = Object.hasOwn(root, "mcpServers")
      ? record(root["mcpServers"], "mcpServers")
      : {};
    if (Object.keys(configs).length > 128)
      throw new TypeError("mcpServers: keep at most 128 servers.");
    for (const key of Object.keys(root)) if (!known.has(key)) unsupported.push(key);
    for (const [id, raw] of Object.entries(configs)) {
      const privateId = containsSecret(id, secrets);
      const field = privateId
        ? "mcpServers.[credential omitted]"
        : scrubSecrets(`mcpServers.${id}`, secrets);
      if (privateId) {
        secretReferences.push(`${field}: credential-bearing server identifier omitted`);
        continue;
      }
      const config = record(raw, field);
      let sensitive = false;
      for (const [key, value] of Object.entries(config)) {
        if (key === "env" || key === "headers") {
          for (const reference of Object.keys(record(value, `${field}.${key}`)))
            secretReferences.push(
              `${sourceLabel(`${field}.${key}.${reference}`)}: referenced only, never imported`,
            );
        } else if (secretKey.test(key))
          secretReferences.push(
            `${sourceLabel(`${field}.${key}`)}: referenced only, never imported`,
          );
        else if (!["command", "args", "url"].includes(key)) unsupported.push(`${field}.${key}`);
        if (["command", "args", "url"].includes(key)) {
          if (
            containsSecret(value, secrets) ||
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
    for (const list of [mapped, unsupported, secretReferences])
      for (const [index, text] of list.entries())
        list[index] = scrubSecrets(text, secrets, list === secretReferences);
  } catch (error) {
    // Credentials in the original error must not escape through its cause or stack.
    // oxlint-disable-next-line eslint/preserve-caught-error
    throw new TypeError(
      scrubSecrets(
        error instanceof Error ? error.message : "source JSON: invalid settings.",
        secrets,
      ),
    );
  }
}
