/**
 * Hermetic scanning tests for core/discovery: fake harness layouts in temp
 * dirs, deterministic env, no network, no real home dirs. Assertions cover
 * the source inventory table (claude, codex, gemini, opencode, cursor,
 * windsurf, cline, github, vscode, mcp-json) plus env overrides, ${VAR}
 * expansion, JSONC/TOML tolerances and issue recording.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  discoveryIssueCount,
  emptyScan,
  resolveCapabilities,
  scanExternalCapabilities,
  stripJsonc,
  parseToml,
  TomlSyntaxError,
  type DiscoveryScan,
} from "../src/core/discovery/index.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-discovery-"));
  roots.push(root);
  return root;
}

function write(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function makeExecutable(file: string): void {
  chmodSync(file, 0o755);
}

function scan(
  cwd: string,
  homeDir: string,
  env: Record<string, string | undefined> = {},
): DiscoveryScan {
  return scanExternalCapabilities({ cwd, homeDir, env });
}

describe("discovery scanning", () => {
  it("scans claude project layout and project scope beats user scope on identical names", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    const projectClaude = join(project, ".claude");
    const userClaude = join(home, ".claude");

    write(
      join(projectClaude, "skills", "foo", "SKILL.md"),
      "---\nname: foo\ndescription: project foo\n---\nbody",
    );
    write(join(projectClaude, "commands", "review.md"), "---\nname: review\n---\ncontent");
    write(join(projectClaude, "tools", "deploy.sh"), "#!/bin/sh\n");
    write(join(projectClaude, "hooks", "pre", "check.sh"), "#!/bin/sh\nexit 0");
    makeExecutable(join(projectClaude, "hooks", "pre", "check.sh"));
    write(join(projectClaude, "extensions", "one", "index.ts"), "export default {}");

    write(join(userClaude, "skills", "foo", "SKILL.md"), "---\nname: foo\n---\nuser body");
    write(join(userClaude, "commands", "review.md"), "user review");
    write(join(userClaude, "tools", "deploy.sh"), "#!/bin/sh\n");
    write(join(userClaude, "hooks", "pre", "check.sh"), "#!/bin/sh\nexit 0");
    makeExecutable(join(userClaude, "hooks", "pre", "check.sh"));
    write(join(userClaude, "extensions", "one", "index.ts"), "export default {}");

    const resolved = resolveCapabilities(scan(project, home));

    const skill = resolved.skills.find((item) => item.name === "foo");
    expect(skill?.scope).toBe("project");
    expect(skill?.description).toBe("project foo");
    expect(skill?.priority).toBe(80);
    expect(skill?.shadowed).toBeUndefined();
    const userSkill = resolved.skills.find((item) => item.name === "foo" && item.scope === "user");
    expect(userSkill?.shadowed).toBe(true);
    expect(resolved.skills).toHaveLength(2);

    const command = resolved.commands.find((item) => item.name === "review");
    expect(command?.scope).toBe("project");
    expect(command?.format).toBe("markdown");

    const tool = resolved.tools.find((item) => item.name === "deploy");
    expect(tool?.scope).toBe("project");
    expect(tool?.format).toBe("exec");

    const hook = resolved.hooks.find((item) => item.name === "check");
    expect(hook?.event).toBe("pre");
    expect(hook?.shell).toBe("sh");
    expect(hook?.scope).toBe("project");

    const extension = resolved.extensions.find((item) => item.name === "one");
    expect(extension?.scope).toBe("project");
    expect(extension?.path).toBe(join(projectClaude, "extensions", "one"));
  });

  it("project claude skill outranks project codex skill (80 > 70)", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, ".claude", "skills", "dupe", "SKILL.md"), "---\nname: dupe\n---\nclaude");
    write(join(project, ".codex", "skills", "dupe", "SKILL.md"), "---\nname: dupe\n---\ncodex");

    const resolved = resolveCapabilities(scan(project, home));
    const winner = resolved.skills.find((item) => item.name === "dupe");
    expect(winner?.source).toBe("claude");
    expect(resolved.skills.filter((item) => item.shadowed)).toHaveLength(1);
  });

  it("root mcp.json outranks project claude mcp (85 > 80)", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(project, "mcp.json"),
      JSON.stringify({ mcpServers: { db: { command: "root-db" } } }),
    );
    write(
      join(project, ".claude", "mcp.json"),
      JSON.stringify({ mcpServers: { db: { command: "claude-db" } } }),
    );

    const resolved = resolveCapabilities(scan(project, home));
    const winner = resolved.mcp.find((item) => item.name === "db");
    expect(winner?.source).toBe("mcp-json");
    expect(winner?.transport.command).toBe("root-db");
    expect(resolved.mcp.filter((item) => item.shadowed)).toHaveLength(1);
  });

  it("user claude mcp outranks project codex mcp (75 > 70)", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(home, ".claude", "mcp.json"),
      JSON.stringify({ mcpServers: { db: { command: "claude-user-db" } } }),
    );
    write(join(project, ".codex", "config.toml"), '[mcp_servers.db]\ncommand = "codex-db"\n');

    const resolved = resolveCapabilities(scan(project, home));
    const winner = resolved.mcp.find((item) => item.name === "db");
    expect(winner?.source).toBe("claude");
    expect(winner?.scope).toBe("user");
    expect(winner?.transport.command).toBe("claude-user-db");
  });

  it("opencode.json tolerates comments and trailing commas", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(project, "opencode.json"),
      [
        "{",
        "  // project config",
        '  "mcp": {',
        '    "server-a": {',
        '      "type": "local",',
        '      "command": ["npx", "-y", "pkg"],',
        '      "env": { "A": "1", },',
        '      "environment": { "B": "2" },',
        '      "enabled": true,',
        "    },",
        "  },",
        "}",
      ].join("\n"),
    );

    const scanResult = scan(project, home);
    const item = scanResult.mcp.find((entry) => entry.name === "server-a");
    expect(item?.transport.type).toBe("stdio");
    expect(item?.transport.command).toBe("npx");
    expect(item?.transport.args).toEqual(["-y", "pkg"]);
    expect(item?.transport.env).toEqual({ A: "1", B: "2" });
    expect(item?.enabled).toBe(true);
    expect(scanResult.issues).toHaveLength(0);
  });

  it("gemini settings.json garbage records an issue and does not throw", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(home, ".gemini", "settings.json"), "not json {{{");

    let scanResult: DiscoveryScan | undefined;
    expect(() => {
      scanResult = scan(project, home);
    }).not.toThrow();
    const issues = scanResult?.issues ?? [];
    expect(scanResult?.mcp ?? []).toHaveLength(0);
    expect(discoveryIssueCount(scanResult ?? emptyScan())).toBe(1);
    expect(issues[0]?.code).toBe("malformed-config");
    expect(issues[0]?.source).toBe("gemini");
  });

  it("missing dirs produce an empty scan", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");

    const scanResult = scan(project, home);
    expect(scanResult.skills).toHaveLength(0);
    expect(scanResult.mcp).toHaveLength(0);
    expect(scanResult.commands).toHaveLength(0);
    expect(scanResult.tools).toHaveLength(0);
    expect(scanResult.hooks).toHaveLength(0);
    expect(scanResult.extensions).toHaveLength(0);
    expect(scanResult.issues).toHaveLength(0);
  });

  it("honors CLAUDE_CONFIG_DIR for the claude user dir", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    const custom = join(root, "custom-claude");
    write(join(custom, "skills", "foo", "SKILL.md"), "---\nname: foo\n---\ncustom");
    write(join(home, ".claude", "skills", "foo", "SKILL.md"), "---\nname: foo\n---\ndefault");

    const scanResult = scan(project, home, { CLAUDE_CONFIG_DIR: custom });
    expect(scanResult.skills).toHaveLength(1);
    expect(scanResult.skills[0]?.path.startsWith(custom)).toBe(true);
  });

  it("expands ${VAR} in mcp command, args and env values", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(home, ".claude", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          svc: {
            command: "${HOME}/bin/svc",
            args: ["--config", "${HOME}/cfg.json"],
            env: { DATA: "${HOME}/data" },
          },
        },
      }),
    );

    const scanResult = scan(project, home, { HOME: home });
    const item = scanResult.mcp.find((entry) => entry.name === "svc");
    expect(item?.transport.command).toBe(join(home, "bin", "svc"));
    expect(item?.transport.args).toEqual(["--config", join(home, "cfg.json")]);
    expect(item?.transport.env).toEqual({ DATA: join(home, "data") });
  });

  it("parses codex config.toml mcp_servers with url, headers, bearer token and env", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(project, ".codex", "config.toml"),
      [
        "[mcp_servers.grep-app]",
        'command = "npx"',
        'args = ["-y", "@modelcontextprotocol/server-grep"]',
        'env = { CWD = "${HOME}" }',
        'url = "https://example.com/mcp"',
        'http_headers = { "X-Token" = "abc" }',
        'bearer_token_env_var = "GITHUB_TOKEN"',
        'cwd = "/tmp"',
        "enabled = true",
        "startup_timeout_sec = 60",
        "",
        "[mcp_servers.local-tool]",
        'command = "node"',
        'args = ["server.js"]',
        "",
      ].join("\n"),
    );

    const scanResult = scan(project, home, { HOME: home, GITHUB_TOKEN: "tok" });
    const remote = scanResult.mcp.find((entry) => entry.name === "grep-app");
    expect(remote?.transport.type).toBe("http");
    expect(remote?.transport.url).toBe("https://example.com/mcp");
    expect(remote?.transport.command).toBe("npx");
    expect(remote?.transport.headers).toEqual({ "X-Token": "abc" });
    expect(remote?.transport.bearerTokenEnvVar).toBe("GITHUB_TOKEN");
    expect(JSON.stringify(remote)).not.toContain("tok");
    expect(remote?.transport.env).toEqual({ CWD: home });
    expect(remote?.transport.cwd).toBe("/tmp");
    expect(remote?.enabled).toBe(true);

    const local = scanResult.mcp.find((entry) => entry.name === "local-tool");
    expect(local?.transport.type).toBe("stdio");
    expect(local?.transport.command).toBe("node");
  });

  it("claude user mcp is first-config-wins between ~/.claude.json and mcp.json", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { a: { command: "from-json" } } }),
    );
    write(
      join(home, ".claude", "mcp.json"),
      JSON.stringify({ mcpServers: { b: { command: "from-file" } } }),
    );

    const scanResult = scan(project, home);
    expect(scanResult.mcp).toHaveLength(1);
    expect(scanResult.mcp[0]?.name).toBe("a");
    expect(scanResult.mcp[0]?.configFile).toBe(join(home, ".claude.json"));
  });

  it("skips non-executable hooks with a skipped-file issue", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, ".claude", "hooks", "pre", "check.sh"), "#!/bin/sh\nexit 0");

    const scanResult = scan(project, home);
    expect(scanResult.hooks).toHaveLength(0);
    expect(
      scanResult.issues.some((issue) => issue.code === "skipped-file" && issue.source === "claude"),
    ).toBe(true);
  });

  it("nested claude commands become dir:cmd aliases", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, ".claude", "commands", "review", "code.md"), "# code review notes");

    const scanResult = scan(project, home);
    expect(scanResult.commands.map((item) => item.name)).toEqual(["review:code"]);
  });

  it("frontmatter name wins over the file name for commands", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, ".claude", "commands", "generic.md"), "---\nname: release\n---\ncontent");

    const scanResult = scan(project, home);
    expect(scanResult.commands.map((item) => item.name)).toEqual(["release"]);
  });

  it("scans copilot skills and instructions with COPILOT_HOME honored", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    const custom = join(root, "custom-copilot");
    write(join(project, ".github", "skills", "foo", "SKILL.md"), "---\nname: foo\n---\nbody");
    write(join(project, ".github", "instructions", "review.md"), "review checklist");
    write(join(project, ".github", "prompts", "debug.md"), "debug prompt");
    write(join(custom, "skills", "bar", "SKILL.md"), "---\nname: bar\n---\nbody");
    write(join(home, ".copilot", "skills", "bar", "SKILL.md"), "---\nname: bar\n---\nignored");

    const scanResult = scan(project, home, { COPILOT_HOME: custom });
    expect(scanResult.skills.map((item) => item.name).toSorted()).toEqual(["bar", "foo"]);
    const foo = scanResult.skills.find((item) => item.name === "foo");
    expect(foo?.source).toBe("github");
    expect(foo?.priority).toBe(30);
    expect(scanResult.commands.map((item) => item.format)).toEqual([
      "instructions",
      "instructions",
    ]);
  });

  it("scans cursor, windsurf and vscode mcp files with their priorities", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { c1: { command: "cursor-svc" } } }),
    );
    write(
      join(project, ".windsurf", "mcp.json"),
      JSON.stringify({ mcpServers: { w1: { command: "ws-svc" } } }),
    );
    write(
      join(project, ".vscode", "mcp.json"),
      JSON.stringify({ servers: { v1: { command: "vs-svc" } } }),
    );

    const scanResult = scan(project, home);
    const c1 = scanResult.mcp.find((item) => item.name === "c1");
    const w1 = scanResult.mcp.find((item) => item.name === "w1");
    const v1 = scanResult.mcp.find((item) => item.name === "v1");
    expect(c1?.source).toBe("cursor");
    expect(c1?.scope).toBe("user");
    expect(c1?.priority).toBe(45);
    expect(w1?.source).toBe("windsurf");
    expect(w1?.priority).toBe(50);
    expect(v1?.source).toBe("vscode");
    expect(v1?.priority).toBe(20);
    expect(v1?.transport.command).toBe("vs-svc");
  });

  it("skips dotfiles everywhere", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, ".claude", "skills", ".hidden", "SKILL.md"), "body");
    write(join(project, ".claude", "commands", ".secret.md"), "content");
    write(join(project, ".claude", "extensions", ".hiddendir", "index.ts"), "export {}");

    const scanResult = scan(project, home);
    expect(scanResult.skills).toHaveLength(0);
    expect(scanResult.commands).toHaveLength(0);
    expect(scanResult.extensions).toHaveLength(0);
  });

  it("walks up ancestors for the project .claude dir", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, ".claude", "skills", "foo", "SKILL.md"), "---\nname: foo\n---\nbody");

    const deep = join(project, "sub", "deep");
    const scanResult = scan(deep, home);
    expect(scanResult.skills).toHaveLength(1);
    expect(scanResult.skills[0]?.scope).toBe("project");
  });

  it("discovers gemini extensions via gemini-extension.json", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(project, ".gemini", "extensions", "xtn", "gemini-extension.json"),
      '{"name":"xtn","version":"1"}',
    );

    const scanResult = scan(project, home);
    const extension = scanResult.extensions.find((item) => item.name === "xtn");
    expect(extension?.source).toBe("gemini");
    expect(extension?.manifest).toEqual({ name: "xtn", version: "1" });
    expect(extension?.path).toBe(join(project, ".gemini", "extensions", "xtn"));
  });

  it("claude extensions require index files or an extensions manifest key", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, ".claude", "extensions", "indexonly", "index.ts"), "export {}");
    write(
      join(project, ".claude", "extensions", "manifested", "package.json"),
      '{"name":"m","extensions":{}}',
    );
    write(join(project, ".claude", "extensions", "nopkg", "package.json"), '{"name":"n"}');
    write(join(project, ".claude", "extensions", "direct.ts"), "export {}");

    const scanResult = scan(project, home);
    const names = scanResult.extensions.map((item) => item.name).toSorted();
    expect(names).toEqual(["direct", "indexonly", "manifested"]);
  });

  it("models cline .clinerules as commands with format rules", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, ".clinerules"), "always use strict mode");

    const single = scan(project, home);
    expect(single.commands).toHaveLength(1);
    expect(single.commands[0]?.name).toBe("clinerules");
    expect(single.commands[0]?.format).toBe("rules");

    const project2 = join(root, "project2");
    write(join(project2, ".clinerules", "general.md"), "rules");
    const asDir = scan(project2, home);
    expect(asDir.commands).toHaveLength(1);
    expect(asDir.commands[0]?.format).toBe("rules");
  });

  it("follows symlinks for extension dirs but not for skills", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    const realExt = join(project, "real-ext");
    write(join(realExt, "index.ts"), "export {}");
    mkdirSync(join(project, ".claude", "extensions"), { recursive: true });
    symlinkSync(realExt, join(project, ".claude", "extensions", "linked"), "dir");
    const realSkill = join(project, "real-skill");
    write(join(realSkill, "SKILL.md"), "body");
    mkdirSync(join(project, ".claude", "skills"), { recursive: true });
    symlinkSync(realSkill, join(project, ".claude", "skills", "linked"), "dir");

    const scanResult = scan(project, home);
    expect(scanResult.extensions.map((item) => item.name)).toContain("linked");
    expect(scanResult.skills.map((item) => item.name)).not.toContain("linked");
  });

  it("records an issue for a broken mcp server entry without throwing", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, "mcp.json"), JSON.stringify({ mcpServers: { broken: {} } }));

    const scanResult = scan(project, home);
    expect(scanResult.mcp).toHaveLength(0);
    expect(scanResult.issues[0]?.code).toBe("unparsable-entry");
  });

  it("rejects malformed command arrays and unsupported MCP URL schemes", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(project, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          badargs: { command: "node", args: ["server.js", 1] },
          badurl: { url: "file:///tmp/server" },
        },
      }),
    );

    const scanResult = scan(project, home);
    expect(scanResult.mcp).toEqual([]);
    expect(scanResult.issues.map((issue) => issue.code)).toEqual([
      "unparsable-entry",
      "unparsable-entry",
    ]);
  });

  it("preserves enabled:false on discovered mcp entries", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(project, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { off: { command: "x", enabled: false } } }),
    );

    const scanResult = scan(project, home);
    expect(scanResult.mcp[0]?.enabled).toBe(false);
  });

  it("handles opencode mcp array form with remote type", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(
      join(project, "opencode.json"),
      JSON.stringify({ mcp: [{ name: "r1", type: "remote", url: "https://remote.example" }] }),
    );

    const scanResult = scan(project, home);
    const item = scanResult.mcp.find((entry) => entry.name === "r1");
    expect(item?.transport.type).toBe("http");
    expect(item?.transport.url).toBe("https://remote.example");
  });

  it("records a malformed-config issue for unreadable JSON mcp files", () => {
    const root = tempDir();
    const home = join(root, "home");
    const project = join(root, "project");
    write(join(project, ".cursor", "mcp.json"), "{ broken");

    const scanResult = scan(project, home);
    expect(scanResult.mcp).toHaveLength(0);
    expect(
      scanResult.issues.some(
        (issue) => issue.code === "malformed-config" && issue.source === "cursor",
      ),
    ).toBe(true);
  });
});

describe("toml parser", () => {
  it("parses codex-style tables, multiline arrays, inline tables and comments", () => {
    const parsed = parseToml(
      [
        "# leading comment",
        "[mcp_servers.svc]",
        "command = 'literal-command'",
        "args = [",
        '  "-y",',
        '  "pkg",',
        "]",
        'env = { KEY = "v" }',
        "enabled = true",
        "count = 3",
        "",
      ].join("\n"),
    );
    expect(parsed["mcp_servers"]).toEqual({
      svc: {
        command: "literal-command",
        args: ["-y", "pkg"],
        env: { KEY: "v" },
        enabled: true,
        count: 3,
      },
    });
  });

  it("throws TomlSyntaxError on malformed input", () => {
    expect(() => parseToml("[mcp_servers\n")).toThrow(TomlSyntaxError);
  });
});

describe("jsonc", () => {
  it("strips comments and trailing commas only outside strings", () => {
    const stripped = stripJsonc('{\n  // c\n  "a": 1, /* x */\n  "b": "http://x",\n}');
    expect(JSON.parse(stripped)).toEqual({ a: 1, b: "http://x" });
  });
});
