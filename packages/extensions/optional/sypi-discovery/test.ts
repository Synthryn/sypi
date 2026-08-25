/**
 * sypi-discovery hermetic suite: fakes the home + project harness layouts
 * (claude/codex/mcp-json) under a temp root, drives the real extension entry
 * through the shared test harness, and asserts what got fed into the
 * process-global external-resource registry, what got registered, and what
 * the /discovery status reports. The external registry is process-global, so
 * every test clears it (and the active harnesses) in teardown.
 */
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearExternalResources,
  getExternalMcpServers,
  getExternalSkillRoots,
} from "@synthryn/sypi-coding-agent/discovery";
import type { ExtensionCommandContext } from "@synthryn/sypi-coding-agent/extension-api";
import type { Component, SelectItem } from "@synthryn/sypi-tui";
import { cleanupActiveHarnesses, createHarness, type Harness } from "../../../../test/harness.ts";
import {
  applyDiscovery,
  expandMarkdownArgs,
  setup,
  splitArgs,
  TRUST_WARNING,
} from "./src/index.ts";
import { stripFrontmatter } from "./src/prompt.ts";
import { pickRow } from "./src/picker.ts";
import { resetDiscoveredCommands } from "./src/wiring.ts";
import {
  itemKindEnabled,
  itemSourceEnabled,
  normalizeDiscoverySettings,
  sourceScopeOptions,
  sourceSettingOf,
  sourceValueOf,
  updateAllowUntrusted,
  updateEnabled,
  updateKind,
  updateSource,
} from "./src/settings.ts";

// ── fixture helpers ──

function write(dir: string, relative: string, content: string): void {
  const path = join(dir, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function writeJson(dir: string, relative: string, value: unknown): void {
  write(dir, relative, `${JSON.stringify(value, null, 2)}\n`);
}

function writeExec(dir: string, relative: string, content: string): void {
  const path = join(dir, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

/**
 * One fixture per wired kind plus a hook, an extension, and a ts/js tool:
 * claude user + project scope, and a root cwd/mcp.json for the mcp-json
 * source. Returns nothing; the scan reads the layout off disk.
 */
function seedFullLayout(homeDir: string, cwd: string): void {
  // claude, user scope.
  write(
    homeDir,
    ".claude/skills/user-skill/SKILL.md",
    "---\nname: user-skill\ndescription: user skill\n---\nDo the user thing.\n",
  );
  write(
    homeDir,
    ".claude/commands/plannanator.md",
    "---\nname: plannanator\n---\nPlan $ARGUMENTS.\n",
  );
  writeJson(homeDir, ".claude/mcp.json", {
    mcpServers: { "user-db": { command: "node", args: ["user-db.js"] } },
  });
  writeExec(homeDir, ".claude/hooks/pre/start.sh", "#!/bin/sh\necho start\n");
  writeJson(homeDir, ".claude/extensions/plug-a/package.json", {
    name: "plug-a",
    extensions: ["entry.js"],
  });
  writeExec(homeDir, ".claude/tools/user-tool.sh", "#!/bin/sh\necho tool-out\n");
  // Distinct basename so the exec and the reported ts/js tool never collide in dedupe.
  write(homeDir, ".claude/tools/user-script.ts", "export const t = 1;\n");
  // claude, project scope.
  write(
    cwd,
    ".claude/skills/proj-skill/SKILL.md",
    "---\nname: proj-skill\n---\nDo the project thing.\n",
  );
  write(cwd, ".claude/commands/projcmd.md", "Proj command body.\n");
  writeJson(cwd, ".claude/.mcp.json", {
    mcpServers: { "proj-db": { command: "node", args: ["proj-db.js"] } },
  });
  // Root mcp.json (mcp-json source).
  writeJson(cwd, "mcp.json", {
    mcpServers: { "root-db": { command: "node", args: ["root-db.js"] } },
  });
}

/** Point product state at a fresh temp home and return the harness + fixture home. */
function layout(): { h: Harness; homeDir: string } {
  const h = createHarness();
  const homeDir = join(h.home, "fixture-home");
  mkdirSync(homeDir, { recursive: true });
  return { h, homeDir };
}

/** A settings.json default of "always" makes every project trusted. */
function trustAll(h: Harness): void {
  writeJson(h.home, "settings.json", { defaultProjectTrust: "always" });
}

/** Register the extension once, with the fixture home as its scan home. */
function setupExtension(h: Harness, homeDir: string): void {
  setup(h.pi, { homeDir });
}

afterEach(() => {
  clearExternalResources();
  resetDiscoveredCommands();
  cleanupActiveHarnesses();
  Reflect.deleteProperty(globalThis, Symbol.for("@synthryn/sypi-coding-agent:theme"));
});

// ── settings normalization + pure helpers ──

describe("sypi-discovery settings block", () => {
  it("normalizes an absent block to the fail-closed-but-enabled defaults", () => {
    expect(normalizeDiscoverySettings(undefined)).toEqual({
      enabled: true,
      allowUntrusted: false,
      sources: {},
      kinds: {},
    });
  });

  it("drops malformed fields per field and keeps well-formed ones", () => {
    expect(
      normalizeDiscoverySettings({
        enabled: "yes",
        allowUntrusted: true,
        sources: { claude: { project: false, user: "nope" } },
        kinds: { skills: false, nonsense: true },
      }),
    ).toEqual({
      enabled: true,
      allowUntrusted: true,
      sources: { claude: { project: false } },
      kinds: { skills: false },
    });
  });

  it("itemKindEnabled gates only the four wired kinds", () => {
    expect(itemKindEnabled("skills", { skills: false })).toBe(false);
    expect(itemKindEnabled("skills", {})).toBe(true);
    expect(itemKindEnabled("hook", { skills: false })).toBe(true);
  });

  it("itemSourceEnabled filters per scope; a missing entry keeps the item", () => {
    expect(itemSourceEnabled("claude", "project", {})).toBe(true);
    expect(itemSourceEnabled("claude", "project", { claude: { project: false } })).toBe(false);
    expect(itemSourceEnabled("claude", "user", { claude: { project: false } })).toBe(true);
    expect(itemSourceEnabled("claude", "global", { claude: { project: false, user: false } })).toBe(
      true,
    );
  });

  it("sourceValueOf and sourceScopeOptions cover the four states (mcp-json has no user scope)", () => {
    expect(sourceValueOf(undefined)).toBe("both");
    expect(sourceValueOf({ project: false, user: false })).toBe("off");
    expect(sourceScopeOptions("mcp-json")).toEqual(["project", "off"]);
    expect(sourceScopeOptions("claude")).toEqual(["both", "project", "user", "off"]);
    expect(sourceSettingOf("claude", "user")).toEqual({ project: false, user: true });
    expect(sourceSettingOf("mcp-json", "project")).toEqual({ project: true });
  });

  it("block updaters merge into the raw block, preserving sibling keys", () => {
    const current = { enabled: false, kinds: { skills: false } };
    expect(updateEnabled(current, true)).toEqual({ enabled: true, kinds: { skills: false } });
    expect(updateKind(current, "mcp", false)).toEqual({
      enabled: false,
      kinds: { skills: false, mcp: false },
    });
    expect(updateSource(current, "claude", "off")).toEqual({
      enabled: false,
      kinds: { skills: false },
      sources: { claude: { project: false, user: false } },
    });
    expect(updateAllowUntrusted(current, true)).toEqual({
      enabled: false,
      kinds: { skills: false },
      allowUntrusted: true,
    });
  });
});

describe("sypi-discovery markdown helpers", () => {
  it("splitArgs handles quotes and whitespace", () => {
    expect(splitArgs("hello \"two words\" 'three  words'")).toEqual([
      "hello",
      "two words",
      "three  words",
    ]);
    expect(splitArgs("  ")).toEqual([]);
  });

  it("expandMarkdownArgs substitutes $1, $ARGUMENTS, $@ and the :-default forms", () => {
    const template =
      "run $1 with ${2:-fallback} all=$ARGUMENTS at=$@ and ${ARGUMENTS:-nope} ${1:-def}";
    expect(expandMarkdownArgs(template, ["alpha", "beta"])).toBe(
      "run alpha with beta all=alpha beta at=alpha beta and alpha beta alpha",
    );
    expect(expandMarkdownArgs(template, [])).toBe("run  with fallback all= at= and nope def");
  });

  it("stripFrontmatter removes a leading YAML block and leaves plain markdown alone", () => {
    expect(stripFrontmatter("---\nname: x\n---\nbody\n")).toBe("body\n");
    expect(stripFrontmatter("no frontmatter")).toBe("no frontmatter");
    expect(stripFrontmatter("---\nunterminated")).toBe("---\nunterminated");
  });
});

// ── wiring behavior through the real entry ──

describe("sypi-discovery disabled settings", () => {
  it("registers the command + settings route but scans nothing", async () => {
    const { h, homeDir } = layout();
    h.scopedSettings.set("discovery", { enabled: false });
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    trustAll(h);

    expect(h.commands.has("discovery")).toBe(true);
    expect(h.settingsRoutes.has("extension-discovery")).toBe(true);
    // No session_start handler was registered, so the event runs nothing.
    expect(await h.emit("session_start", { type: "session_start" })).toEqual([]);
    expect(getExternalSkillRoots()).toEqual([]);
    expect(getExternalMcpServers()).toEqual([]);

    await h.runCommand("discovery");
    expect(h.notifications.at(-1)?.message).toBe(
      "discovery: inactive — disabled (enable via /discovery enable or settings → integrations → discovery)",
    );
  });
});

describe("sypi-discovery enabled + trusted project", () => {
  it("feeds skills roots + mcp servers, registers commands + exec tools, on session start", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    trustAll(h);

    await h.emit("session_start", { type: "session_start" });

    expect(getExternalSkillRoots().toSorted()).toEqual(
      [
        join(homeDir, ".claude", "skills", "user-skill"),
        join(h.cwd, ".claude", "skills", "proj-skill"),
      ].toSorted(),
    );
    expect(
      getExternalMcpServers()
        .map((s) => s.name)
        .toSorted(),
    ).toEqual(["proj-db", "root-db", "user-db"]);
    expect(getExternalMcpServers()[0]?.transport.command).toBeDefined();
    expect([...h.commands.keys()].toSorted()).toEqual(["discovery", "plannanator", "projcmd"]);
    expect(h.commands.get("plannanator")).toMatchObject({ commandPalette: "inherited" });
    expect(h.commands.get("projcmd")).toMatchObject({ commandPalette: "inherited" });
    expect(h.commands.get("discovery")).not.toMatchObject({ commandPalette: "inherited" });
    expect([...h.tools.keys()].toSorted()).toEqual(["user-tool"]);
  });

  it("a discovered markdown command expands $ARGUMENTS and sends the prompt", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    trustAll(h);
    await h.emit("session_start", { type: "session_start" });

    await h.runCommand("plannanator", "world");
    const sent = h.sentMessages.at(-1);
    // The prompt body keeps the file's bytes, trailing newline included.
    expect(sent?.content).toBe("Plan world.\n");
  });

  it("a discovered exec tool runs its script and reports output", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    trustAll(h);
    await h.emit("session_start", { type: "session_start" });

    const result = await h.callTool("user-tool", {});
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe("tool-out");
    expect(result.details).toEqual({ source: "claude", name: "user-tool" });
  });

  it("status reports per-kind counts, per-source counts, hooks/extensions not executed, and ts/js tools not loaded", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    trustAll(h);

    await h.runCommand("discovery");
    expect(h.notifications.at(-1)?.message).toBe(
      "discovery: active — project trusted · skills 2, mcp 3, commands 2, tools 2 · " +
        "hooks 1 + extensions 1 detected, not executed · 1 ts/js tool(s) detected, not loaded · issues 0",
    );

    const detailed = applyDiscovery(h.pi, h.ctx, { homeDir, agentDir: h.home });
    expect(detailed.active).toBe(true);
    expect(detailed.reason).toBe("active");
    expect(detailed.kinds).toEqual({ skills: 2, mcp: 3, commands: 2, tools: 2 });
    expect(detailed.sourceCounts).toEqual({ claude: 10, "mcp-json": 1 });
    expect(detailed.hooksDetected).toBe(1);
    expect(detailed.extensionsDetected).toBe(1);
    expect(detailed.tsJsTools).toBe(1);
    expect(detailed.issues).toBe(0);
    expect(detailed.skillRoots).toBe(2);
    expect(detailed.mcpServers).toBe(3);
    expect(detailed.registeredCommands).toBe(2);
    expect(detailed.registeredTools).toBe(1);
  });
});

describe("sypi-discovery project-trust gate", () => {
  it("untrusted project: inactive, warns, feeds nothing", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    // No settings.json: the implicit default is "ask" → unknown → untrusted.

    await h.emit("session_start", { type: "session_start" });

    expect(h.notifications.some((n) => n.message === TRUST_WARNING && n.level === "warning")).toBe(
      true,
    );
    expect(getExternalSkillRoots()).toEqual([]);
    expect(getExternalMcpServers()).toEqual([]);
    expect(h.commands.has("plannanator")).toBe(false);
    expect(h.tools.has("user-tool")).toBe(false);

    await h.runCommand("discovery");
    expect(h.notifications.at(-1)?.message).toBe(
      "discovery: inactive — project not trusted (9 items found, not imported; " +
        "allow untrusted or trust the project)",
    );
  });

  it("allowUntrusted activates an untrusted project without a warning", async () => {
    const { h, homeDir } = layout();
    h.scopedSettings.set("discovery", { allowUntrusted: true });
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);

    await h.emit("session_start", { type: "session_start" });

    expect(h.notifications.some((n) => n.message === TRUST_WARNING)).toBe(false);
    expect(getExternalSkillRoots().length).toBeGreaterThan(0);
    await h.runCommand("discovery");
    expect(h.notifications.at(-1)?.message).toContain(
      "discovery: active — project untrusted, allow untrusted on",
    );
  });

  it("an explicit trust store entry decides before the default", async () => {
    const { h, homeDir } = layout();
    // Realpath so the store's canonicalized lookup matches.
    writeJson(h.home, "trust.json", { [realpathSync(h.cwd)]: true });
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);

    await h.emit("session_start", { type: "session_start" });
    expect(getExternalSkillRoots().length).toBeGreaterThan(0);
  });
});

describe("sypi-discovery source + kind narrowing", () => {
  it("per-source scope filters drop only that source's items", async () => {
    const { h, homeDir } = layout();
    h.scopedSettings.set("discovery", { sources: { claude: { project: false, user: false } } });
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    trustAll(h);

    const status = applyDiscovery(h.pi, h.ctx, { homeDir, agentDir: h.home });
    expect(status.kinds).toEqual({ mcp: 1 });
    expect(status.sourceCounts).toEqual({ "mcp-json": 1 });
    expect(status.hooksDetected).toBe(0);
    expect(status.extensionsDetected).toBe(0);
    expect(getExternalSkillRoots()).toEqual([]);
    expect(getExternalMcpServers().map((s) => s.name)).toEqual(["root-db"]);
  });

  it("a per-scope toggle keeps the other scope", async () => {
    const { h, homeDir } = layout();
    h.scopedSettings.set("discovery", { sources: { claude: { user: false } } });
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    trustAll(h);

    const status = applyDiscovery(h.pi, h.ctx, { homeDir, agentDir: h.home });
    expect(status.kinds).toEqual({ skills: 1, mcp: 2, commands: 1 });
    expect(status.sourceCounts).toEqual({ claude: 3, "mcp-json": 1 });
  });

  it("per-kind filters narrow what gets fed and registered", async () => {
    const { h, homeDir } = layout();
    h.scopedSettings.set("discovery", { kinds: { skills: false } });
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    trustAll(h);

    const status = applyDiscovery(h.pi, h.ctx, { homeDir, agentDir: h.home });
    expect(status.kinds).toEqual({ mcp: 3, commands: 2, tools: 2 });
    expect(status.skillRoots).toBe(0);
    expect(status.registeredCommands).toBe(2);
    expect(status.registeredTools).toBe(1);
    expect(getExternalSkillRoots()).toEqual([]);
    expect(getExternalMcpServers()).toHaveLength(3);
  });
});

describe("sypi-discovery command-name collisions", () => {
  it("skips a discovered command that a builtin or the extension claims; SyPi wins", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    // "trust" is a builtin slash command; "discovery" is this extension's own.
    write(h.cwd, ".claude/commands/trust.md", "Builtin collision body.\n");
    write(h.cwd, ".claude/commands/discovery.md", "Self collision body.\n");
    trustAll(h);

    const status = applyDiscovery(h.pi, h.ctx, { homeDir, agentDir: h.home });
    expect(status.skippedCommands.toSorted()).toEqual(["discovery", "trust"]);
    expect(status.registeredCommands).toBe(2);
    expect(h.commands.has("plannanator")).toBe(true);
    // The winner survives: "discovery" still resolves to the extension command.
    expect(h.commands.get("discovery")?.description).toContain("External harness discovery");

    await h.runCommand("discovery");
    expect(h.notifications.at(-1)?.message).toContain("skipped /discovery, /trust (collision)");
  });
});

describe("sypi-discovery scan issues", () => {
  it("counts malformed configs as issues without throwing", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    trustAll(h);
    write(h.cwd, "mcp.json", '{ "mcpServers": "not-a-map" }\n');

    await h.emit("session_start", { type: "session_start" });
    await h.runCommand("discovery");
    expect(h.notifications.at(-1)?.message).toContain("issues 1");
  });
});

describe("sypi-discovery /discovery toggles", () => {
  it("disable clears the feeds and stops scanning; enable restores it", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);
    trustAll(h);
    await h.emit("session_start", { type: "session_start" });
    expect(getExternalMcpServers().length).toBeGreaterThan(0);

    await h.runCommand("discovery", "disable");
    expect(h.scopedSettings.get("discovery")?.enabled).toBe(false);
    expect(getExternalSkillRoots()).toEqual([]);
    expect(getExternalMcpServers()).toEqual([]);
    expect(h.notifications.at(-1)?.message).toContain("inactive — disabled");

    await h.runCommand("discovery", "enable");
    expect(h.scopedSettings.get("discovery")?.enabled).toBe(true);
    expect(getExternalMcpServers().length).toBeGreaterThan(0);
    expect(h.notifications.at(-1)?.message).toContain("discovery: active");
  });

  it("allow/deny flip allowUntrusted and gate an untrusted project", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    seedFullLayout(homeDir, h.cwd);

    await h.runCommand("discovery", "allow");
    expect(h.scopedSettings.get("discovery")?.allowUntrusted).toBe(true);
    expect(h.notifications.at(-1)?.message).toContain(
      "active — project untrusted, allow untrusted on",
    );

    await h.runCommand("discovery", "deny");
    expect(h.scopedSettings.get("discovery")?.allowUntrusted).toBe(false);
    expect(getExternalSkillRoots()).toEqual([]);
    expect(getExternalMcpServers()).toEqual([]);
    expect(h.notifications.at(-1)?.message).toContain("inactive — project not trusted");
  });

  it("an unknown subcommand reports usage as a warning", async () => {
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    await h.runCommand("discovery", "frobnicate");
    expect(h.notifications.at(-1)?.level).toBe("warning");
    expect(h.notifications.at(-1)?.message).toContain("usage: /discovery");
  });
});

describe("sypi-discovery settings route", () => {
  it("preserves the active row and legacy select fallback", async () => {
    const rows: SelectItem[] = [
      { value: "first", label: "first row" },
      { value: "second", label: "second row" },
    ];
    interface BoardOptions {
      readonly factory: (
        tui: unknown,
        theme: unknown,
        keybindings: unknown,
        done: (value: string | undefined) => void,
      ) => Component;
    }
    const boardContext = {
      ui: {
        select: async (): Promise<undefined> => undefined,
        runBoard: async (options: BoardOptions): Promise<{ value: string | undefined }> => {
          let value: string | undefined;
          const component = options.factory(undefined, undefined, undefined, (next) => {
            value = next;
          });
          component.handleInput?.("\r");
          return { value };
        },
      },
    } as unknown as ExtensionCommandContext;
    await expect(pickRow(boardContext, rows, "rows", 1)).resolves.toBe("second");

    const fallbackContext = {
      ui: {
        select: async (): Promise<string> => "second row",
      },
    } as unknown as ExtensionCommandContext;
    await expect(pickRow(fallbackContext, rows, "rows", 0)).resolves.toBe("second");
  });

  it("toggles enabled and kind rows through the board seam", async () => {
    // The picker theme comes from the host global.
    (globalThis as Record<symbol, unknown>)[Symbol.for("@synthryn/sypi-coding-agent:theme")] = {
      fg: (_role: string, text: string) => text,
    };
    const { h, homeDir } = layout();
    setupExtension(h, homeDir);
    const route = h.settingsRoutes.get("extension-discovery") as {
      open: (ctx: unknown) => Promise<void>;
    };
    // enabled → off, then cancel.
    h.queueCustom("enabled");
    h.queueCustom("off");
    h.queueCustom(undefined);
    await route.open(h.ctx);
    expect(h.scopedSettings.get("discovery")?.enabled).toBe(false);
    // kind:skills → off, then cancel.
    h.queueCustom("kind:skills");
    h.queueCustom("off");
    h.queueCustom(undefined);
    await route.open(h.ctx);
    expect(h.scopedSettings.get("discovery")?.kinds).toEqual({ skills: false });
  });
});
