import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  combineExternalItems,
  scanExternalSources,
  type ExternalItem,
  type ExternalSource,
} from "../../../../packages/runtime/src/profiles/external-sources.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const SKILL = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: A fixture skill.\n---\n${body}\n`;

async function fixture(
  home: Record<string, string>,
  project: Record<string, string> = {},
): Promise<{ home: string; project: string }> {
  const base = await mkdtemp(join(realpathSync(tmpdir()), "sypi-sources-"));
  roots.push(base);
  const made = { home: join(base, "home"), project: join(base, "project") };
  for (const [root, files] of [
    [made.home, home],
    [made.project, project],
  ] as const) {
    await mkdir(root, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
  }
  return made;
}

const item = (found: readonly ExternalSource[], product: string, label: string): ExternalItem => {
  const hit = found
    .find((source) => source.product === product)
    ?.items.find((i) => i.label === label);
  if (hit === undefined) throw new Error(`${product} ${label} was not found`);
  return hit;
};

/** What a program on PATH needs in its name to be one. */
const SHIM = process.platform === "win32" ? ".cmd" : "";
const json = (value: unknown): string => JSON.stringify(value);
const SERVER = { command: "/usr/bin/example", args: ["--read-only"] };

/** One case per tool: where its files live and what the scan must list from them. */
const MCP_CASES: readonly {
  name: string;
  scope: "home" | "project";
  path: string;
  text: string;
  product: string;
  label: string;
  summary: string;
}[] = [
  {
    name: "VS Code workspace mcp.json",
    scope: "project",
    path: ".vscode/mcp.json",
    text: json({ servers: { fx: { type: "stdio", ...SERVER } } }),
    product: "VS Code",
    label: "fx",
    summary: "command: /usr/bin/example --read-only",
  },
  {
    name: "VS Code settings.json with comments",
    scope: "project",
    path: ".vscode/settings.json",
    text: `{\n // editor\n "editor.tabSize": 2,\n "mcp": { "servers": { "fx": ${json({ type: "http", url: "https://example.invalid/mcp" })} } },\n}`,
    product: "VS Code",
    label: "fx",
    summary: "url: https://example.invalid/mcp",
  },
  {
    name: "VS Code user settings on macOS",
    scope: "home",
    path: "Library/Application Support/Code/User/settings.json",
    text: json({ mcp: { servers: { fx: SERVER } } }),
    product: "VS Code",
    label: "fx",
    summary: "command: /usr/bin/example --read-only",
  },
  {
    name: "Cursor",
    scope: "home",
    path: ".cursor/mcp.json",
    text: json({ mcpServers: { fx: SERVER } }),
    product: "Cursor",
    label: "fx",
    summary: "command: /usr/bin/example --read-only",
  },
  {
    name: "Windsurf",
    scope: "home",
    path: ".codeium/windsurf/mcp_config.json",
    text: json({ mcpServers: { fx: SERVER } }),
    product: "Windsurf",
    label: "fx",
    summary: "command: /usr/bin/example --read-only",
  },
  {
    name: "Claude Code project",
    scope: "project",
    path: ".mcp.json",
    text: json({ mcpServers: { fx: { type: "stdio", ...SERVER } } }),
    product: "Claude Code",
    label: "fx",
    summary: "command: /usr/bin/example --read-only",
  },
  {
    name: "Claude Desktop",
    scope: "home",
    path: "Library/Application Support/Claude/claude_desktop_config.json",
    text: json({ mcpServers: { fx: SERVER }, globalShortcut: "Ctrl+Space" }),
    product: "Claude Desktop",
    label: "fx",
    summary: "command: /usr/bin/example --read-only",
  },
  {
    name: "Gemini CLI with httpUrl",
    scope: "home",
    path: ".gemini/settings.json",
    text: json({ mcpServers: { fx: { httpUrl: "https://example.invalid/mcp" } } }),
    product: "Gemini CLI",
    label: "fx",
    summary: "url: https://example.invalid/mcp",
  },
  {
    name: "OpenCode with a command array",
    scope: "project",
    path: "opencode.jsonc",
    text: `{ // servers\n "mcp": { "fx": { "type": "local", "command": ["/usr/bin/example", "--read-only"], "enabled": true } } }`,
    product: "OpenCode",
    label: "fx",
    summary: "command: /usr/bin/example --read-only",
  },
  {
    name: "Codex CLI config.toml",
    scope: "home",
    path: ".codex/config.toml",
    text: `model = "x"\n[mcp_servers.fx]\ncommand = "/usr/bin/example"\nargs = ["--read-only"]\n`,
    product: "Codex CLI",
    label: "fx",
    summary: "command: /usr/bin/example --read-only",
  },
];

describe("external MCP sources", () => {
  it.each(MCP_CASES)("$name lists a disabled server and writes nothing", async (c) => {
    const place = await fixture(
      c.scope === "home" ? { [c.path]: c.text } : {},
      c.scope === "project" ? { [c.path]: c.text } : {},
    );
    const found = await scanExternalSources(place);
    const server = item(found, c.product, c.label);
    expect(server.blocked).toBeUndefined();
    expect(server.kind).toBe("mcp");
    expect(server.server?.enabled).toBe(false);
    expect(server.preview).toContain(c.summary);
    expect(await readFile(join(place[c.scope], c.path), "utf8")).toBe(c.text);
  });

  it("names credentials without carrying them and blocks a secret-bearing transport", async () => {
    const place = await fixture({
      ".cursor/mcp.json": json({
        mcpServers: {
          withenv: { ...SERVER, env: { API_KEY: "synthetic-private-value" } },
          query: { url: "https://example.invalid/mcp?token=synthetic-private-query" },
          npx: { command: "npx", args: ["pkg"] },
        },
      }),
    });
    const found = await scanExternalSources({ ...place, path: "" });
    const withenv = item(found, "Cursor", "withenv");
    expect(withenv.blocked).toBeUndefined();
    expect(withenv.server?.enabled).toBe(false);
    expect(withenv.secretReferences.join("\n")).toContain("API_KEY");
    expect(JSON.stringify(found)).not.toContain("synthetic-private");
    expect(item(found, "Cursor", "query").blocked).toBeDefined();
    expect(item(found, "Cursor", "npx").blocked).toContain("not found on PATH");
  });

  it("resolves a bare command on the client's PATH and imports it disabled", async () => {
    const bin = await mkdtemp(join(realpathSync(tmpdir()), "sypi-bin-"));
    roots.push(bin);
    const tool = join(bin, `real-npx${SHIM}`);
    await writeFile(tool, "#!/bin/sh\n", { mode: 0o755 });
    await symlink(tool, join(bin, `npx${SHIM}`));
    await writeFile(join(bin, "plain"), "x", { mode: 0o644 });
    const place = await fixture({
      ".cursor/mcp.json": json({
        mcpServers: {
          viaPath: { command: "npx", args: ["-y", "pkg"] },
          notExecutable: { command: "plain" },
          missing: { command: "uvx" },
          relative: { command: "./run.sh" },
        },
      }),
    });
    const found = await scanExternalSources({
      ...place,
      path: ["relative/dir", bin].join(delimiter),
    });
    const server = item(found, "Cursor", "viaPath");
    expect(server.blocked).toBeUndefined();
    expect(server.server?.enabled).toBe(false);
    expect(server.server?.transport).toMatchObject({ command: tool, argv: ["-y", "pkg"] });
    const shown = process.platform === "win32" ? tool : `${join(bin, "npx")} (${tool})`;
    expect(server.preview).toBe(`command: npx -> ${shown} -y pkg`);
    expect(server.mapped.join("\n")).toContain(`npx -> ${shown}`);
    expect(item(found, "Cursor", "notExecutable").blocked).toContain("not found on PATH");
    expect(item(found, "Cursor", "missing").blocked).toContain("not found on PATH");
    expect(item(found, "Cursor", "relative").blocked).toContain("absolute command");
    const without = await scanExternalSources({ ...place, path: "" });
    expect(item(without, "Cursor", "viaPath").blocked).toContain("not found on PATH");
  });

  it("resolves an OpenCode command array's first element", async () => {
    const bin = await mkdtemp(join(realpathSync(tmpdir()), "sypi-bin-"));
    roots.push(bin);
    await writeFile(join(bin, `uvx${SHIM}`), "#!/bin/sh\n", { mode: 0o755 });
    const place = await fixture(
      {},
      { "opencode.json": json({ mcp: { a: { command: ["uvx", "tool"] } } }) },
    );
    const server = item(await scanExternalSources({ ...place, path: bin }), "OpenCode", "a");
    expect(server.blocked).toBeUndefined();
    expect(server.server?.transport).toMatchObject({
      command: join(bin, `uvx${SHIM}`),
      argv: ["tool"],
    });
  });

  it("lists a malformed file as blocked instead of hiding it", async () => {
    const place = await fixture({ ".cursor/mcp.json": "{ not json" });
    const [source] = await scanExternalSources(place);
    expect(source?.items[0]?.blocked).toContain("JSON");
  });

  it("refuses a file reached through a linked folder", async () => {
    const place = await fixture({}, {});
    const outside = await mkdtemp(join(realpathSync(tmpdir()), "sypi-outside-"));
    roots.push(outside);
    await writeFile(join(outside, "mcp.json"), json({ mcpServers: { fx: SERVER } }));
    await symlink(outside, join(place.project, ".cursor"));
    const [source] = await scanExternalSources(place);
    expect(source?.items.map((i) => i.blocked)).toEqual([expect.stringContaining("readable")]);
  });
});

describe("external instruction and skill sources", () => {
  const TEXT_CASES = [
    { product: "Cursor", scope: "project", path: ".cursorrules", label: ".cursorrules" },
    { product: "Cursor", scope: "project", path: ".cursor/rules/style.mdc", label: "style.mdc" },
    { product: "Windsurf", scope: "project", path: ".windsurfrules", label: ".windsurfrules" },
    { product: "Windsurf", scope: "project", path: ".windsurf/rules/a.md", label: "a.md" },
    {
      product: "Windsurf",
      scope: "home",
      path: ".codeium/windsurf/memories/global_rules.md",
      label: "global_rules.md",
    },
    { product: "Claude Code", scope: "project", path: "CLAUDE.md", label: "CLAUDE.md" },
    { product: "Claude Code", scope: "home", path: ".claude/CLAUDE.md", label: "CLAUDE.md" },
    { product: "Gemini CLI", scope: "project", path: "GEMINI.md", label: "GEMINI.md" },
    { product: "Gemini CLI", scope: "home", path: ".gemini/GEMINI.md", label: "GEMINI.md" },
    {
      product: "OpenCode",
      scope: "home",
      path: ".config/opencode/AGENTS.md",
      label: "AGENTS.md",
    },
    { product: "Codex CLI", scope: "home", path: ".codex/AGENTS.md", label: "AGENTS.md" },
    {
      product: "Codex CLI, OpenCode",
      scope: "project",
      path: "AGENTS.md",
      label: "AGENTS.md",
    },
    {
      product: "GitHub Copilot",
      scope: "project",
      path: ".github/copilot-instructions.md",
      label: "copilot-instructions.md",
    },
    {
      product: "GitHub Copilot",
      scope: "project",
      path: ".github/instructions/ts.instructions.md",
      label: "ts.instructions.md",
    },
  ] as const;

  it.each(TEXT_CASES)("$product $path is an independent text copy", async (c) => {
    const text = `Rule from ${c.path}.\n`;
    const place = await fixture(
      c.scope === "home" ? { [c.path]: text } : {},
      c.scope === "project" ? { [c.path]: text } : {},
    );
    const found = await scanExternalSources(place);
    const copy = item(found, c.product, c.label);
    expect(copy.kind).toBe("instructions");
    expect(copy.blocked).toBeUndefined();
    expect(copy.preview).toBe(text);
    expect(combineExternalItems([copy]).document.instructions.text).toBe(text);
  });

  it("finds skills and keeps only the body as text", async () => {
    const place = await fixture(
      { ".claude/skills/lint/SKILL.md": SKILL("lint", "Run the linter first.") },
      { ".opencode/skill/fmt/SKILL.md": SKILL("fmt", "Format before commit.") },
    );
    const found = await scanExternalSources(place);
    const lint = item(found, "Claude Code", "lint");
    expect(lint.kind).toBe("skill");
    expect(lint.preview.trim()).toBe("Run the linter first.");
    expect(lint.unsupported.join("\n")).toContain("scripts, assets");
    expect(item(found, "OpenCode", "fmt").blocked).toBeUndefined();
  });

  it("blocks bad skill metadata, secrets and private paths but lists them", async () => {
    const place = await fixture(
      {},
      {
        ".claude/skills/bad/SKILL.md": "no frontmatter",
        "CLAUDE.md": "token=opaque123456789",
        "GEMINI.md": "Look in /Users/someone/private",
        ".cursorrules": "fine",
      },
    );
    const found = await scanExternalSources(place);
    expect(item(found, "Claude Code", "bad").blocked).toContain("frontmatter");
    expect(item(found, "Claude Code", "CLAUDE.md").blocked).toContain("secret-like");
    expect(JSON.stringify(found)).not.toContain("opaque123456789");
    expect(item(found, "Gemini CLI", "GEMINI.md").blocked).toBeDefined();
    expect(item(found, "Cursor", ".cursorrules").blocked).toBeUndefined();
  });

  it("refuses only real paths and names the rule, line and path that failed", async () => {
    const place = await fixture(
      {},
      {
        ".cursorrules": "Type /help or /model; use a/b paths and https://example.com/a/b.",
        "CLAUDE.md": "# Notes\n\nSee @/Users/someone/.notes/AGENTS.md first.",
        "GEMINI.md": "Logs live in /tmp/sypi-logs.",
        "AGENTS.md": `${"x".repeat(64 * 1024)}y`,
        ".windsurfrules": "one\u0000two",
      },
    );
    const found = await scanExternalSources(place);
    expect(item(found, "Cursor", ".cursorrules").blocked).toBeUndefined();
    expect(item(found, "Claude Code", "CLAUDE.md").blocked).toBe(
      "has a private path on line 3: /Users/someone/.notes/AGENTS.md",
    );
    expect(item(found, "Gemini CLI", "GEMINI.md").blocked).toContain("line 1: /tmp/sypi-logs.");
    expect(item(found, "Codex CLI, OpenCode", "AGENTS.md").blocked).toContain("larger than 64 KiB");
    expect(item(found, "Windsurf", ".windsurfrules").blocked).toContain("NUL");
  });
});

describe("combining chosen items", () => {
  it("joins instructions, keeps servers disabled and reports clashing ids", async () => {
    const place = await fixture(
      { ".cursor/mcp.json": json({ mcpServers: { fx: SERVER } }) },
      {
        ".cursorrules": "One.",
        "CLAUDE.md": "Two.",
        ".mcp.json": json({ mcpServers: { fx: SERVER } }),
      },
    );
    const found = await scanExternalSources(place);
    const rules = item(found, "Cursor", ".cursorrules");
    const claude = item(found, "Claude Code", "CLAUDE.md");
    const cursor = item(found, "Cursor", "fx");
    const preview = combineExternalItems([rules, claude, cursor]);
    expect(preview.document.instructions.text).toBe("One.\n\nTwo.");
    expect(preview.servers.map((s) => [s.id, s.enabled])).toEqual([["fx", false]]);
    const other = item(found, "Claude Code", "fx");
    expect(() => combineExternalItems([cursor, other])).toThrow("share this id");
    expect(() => combineExternalItems([{ ...rules, blocked: "no" }])).toThrow("no");
  });

  it("an empty folder finds nothing", async () => {
    expect(await scanExternalSources(await fixture({}))).toEqual([]);
  });
});
