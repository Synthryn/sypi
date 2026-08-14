import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PointerIntent, RenderContext, SelectListTheme } from "@synthryn/sypi-tui";
import {
  createDiagnosticsBoard,
  diagnosticsItems,
  diagnosticsWorkspace,
  getAgentDir,
  projectSlug,
  sandboxSupport,
  type AuthMap,
  type CheapProvider,
  type GateDescriptor,
  type Profile,
  type SandboxResolution,
} from "@synthryn/sypi-coding-agent/extension-api";
import { createHarness } from "../../../../test/harness.ts";
import {
  defaultBinaryExists,
  listInstalledExtensions,
  measureScratch,
  readCodegraphSnapshot,
  readProfileRaw,
  readStateHealth,
  realSeams,
} from "./src/collect.ts";
import { registerDoctor } from "./src/index.ts";
import {
  authRows,
  buildReport,
  type CodegraphSnapshot,
  type ConfigResources,
  type DoctorReport,
  type DoctorSeams,
  formatBytes,
  formatDuration,
  mcpRows,
  probeAuth,
  probeCheapFailures,
  probeCheapQuery,
  probeCodegraph,
  probeConfig,
  probeExtensions,
  probeGate,
  probeMcp,
  probeProfiles,
  probePromptCacheAudit,
  probeRoster,
  probeRtk,
  probeRuntime,
  probeSandbox,
  probeScratch,
  probeTerminal,
  readTerminalEnvironment,
  rollup,
} from "./src/probes.ts";
import { GLYPH, renderReport } from "./src/render.ts";

const NOW = 1_700_000_000_000;
const CATALOG: readonly CheapProvider[] = [
  { authKey: "kimi-coding", model: "kimi-coding/kimi" },
  { authKey: "openrouter", model: "openrouter/deepseek" },
];

const FOUND_GATE: GateDescriptor = {
  found: true,
  source: "package.json",
  commands: [{ command: "npm", args: ["run", "check"], label: "npm run check" }],
  reason: 'package.json "check" script',
};
const NO_GATE: GateDescriptor = {
  found: false,
  source: "none",
  commands: [],
  reason: "no gate found",
};

const profileWith = (mcp: Record<string, unknown>): Profile => ({ name: "personal", mcp });
const goodOnly = (name: string): Profile | undefined => (name === "good" ? { name } : undefined);

const FRESH_CODEGRAPH: CodegraphSnapshot = {
  present: true,
  builtAt: NOW - 60_000,
  files: 3,
  defs: 5,
  refs: 8,
};
const FULL_SANDBOX_SUPPORT = sandboxSupport("darwin", {
  seatbelt: () => ({ enforcement: "full" }),
});

function makeSeams(overrides: Partial<DoctorSeams> = {}): DoctorSeams {
  return {
    now: () => NOW,
    auth: { "kimi-coding": { type: "oauth", access: "t", expires: NOW + 3_600_000, refresh: "r" } },
    authHealth: "ok",
    catalog: CATALOG,
    cheapFailures: [],
    rtkBinary: "rtk",
    binaryExists: () => true,
    activeProfile: undefined,
    activeProfileName: "personal",
    activeProfileRaw: undefined,
    profileNames: [],
    readProfileByName: () => undefined,
    stateHealth: "ok",
    gate: FOUND_GATE,
    scratch: { bytes: 1024, sessions: 1, truncated: false },
    configResources: { rulesets: undefined, themes: undefined, extensions: undefined },
    codegraph: FRESH_CODEGRAPH,
    sandboxSupport: FULL_SANDBOX_SUPPORT,
    sandboxConfig: { kind: "off" },
    runtime: {
      identity: "sypi",
      version: "0.2.0",
      cwd: "/work/repo",
      activeProfile: "personal",
      statePath: "/state/state.json",
    },
    extensionNames: ["sypi-doctor", "sypi-tools"],
    roster: { agents: 2, issues: [], toolNames: ["read", "bash"] },
    terminal: {
      colorDepth: "truecolor",
      noColor: false,
      kitty: true,
      tty: true,
      term: "xterm-kitty",
      colorTerm: "",
      termProgram: "kitty",
    },
    ...overrides,
  };
}

const NO_RESOURCES: ConfigResources = {
  rulesets: undefined,
  themes: undefined,
  extensions: undefined,
};

describe("formatDuration / formatBytes / rollup", () => {
  it("formats durations across minute/hour/day boundaries", () => {
    expect(formatDuration(-5)).toBe("0m");
    expect(formatDuration(45 * 60_000)).toBe("45m");
    expect(formatDuration((2 * 60 + 4) * 60_000)).toBe("2h04");
    expect(formatDuration(3 * 60 * 60_000)).toBe("3h");
    expect(formatDuration((25 * 60 + 0) * 60_000)).toBe("1d1h");
  });

  it("formats byte sizes", () => {
    expect(formatBytes(842)).toBe("842 B");
    expect(formatBytes(3_500_000)).toBe("3.3 MB");
    expect(formatBytes(15 * 1024 * 1024 * 1024)).toBe("15 GB");
  });

  it("rolls up worst health", () => {
    expect(rollup(["ok", "ok"])).toBe("ok");
    expect(rollup(["ok", "warn"])).toBe("warn");
    expect(rollup(["warn", "fail", "ok"])).toBe("fail");
  });
});

describe("probeAuth", () => {
  it("warns when no credentials are stored", () => {
    const result = probeAuth({}, NOW);
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("no credentials");
  });

  it("reports a valid api key as ok", () => {
    const result = probeAuth({ anthropic: { type: "api_key", key: "sk-ant-xxx" } }, NOW);
    expect(result.health).toBe("ok");
    expect(result.summary).toBe("1/1 providers valid");
  });

  it("surfaces an expired OAuth token with no refresh as a failure", () => {
    const auth: AuthMap = { xai: { type: "oauth", access: "t", expires: NOW - 1_000 } };
    const result = probeAuth(auth, NOW);
    expect(result.health).toBe("fail");
    expect(result.detail.join("\n")).toContain("expired and no refresh");
    expect(result.detail.join("\n")).toContain("[INVALID]");
  });

  it("treats an expired-but-refreshable OAuth token as valid, noting the refresh", () => {
    const auth: AuthMap = {
      xai: { type: "oauth", access: "t", expires: NOW - 1_000, refresh: "r" },
    };
    const rows = authRows(auth, NOW);
    expect(rows[0]?.valid).toBe(true);
    expect(rows[0]?.note).toContain("refreshes on use");
  });

  it("warns (not fails) when some providers are valid and others are not", () => {
    const auth: AuthMap = {
      good: { type: "api_key", key: "k" },
      bad: { type: "oauth", access: "t", expires: NOW - 1 },
    };
    const result = probeAuth(auth, NOW);
    expect(result.health).toBe("warn");
    expect(result.summary).toBe("1/2 providers valid");
  });

  it("notes future OAuth expiry as a duration", () => {
    const rows = authRows({ k: { type: "oauth", access: "t", expires: NOW + 90 * 60_000 } }, NOW);
    expect(rows[0]?.note).toBe("oauth, expires in 1h30");
  });

  it("reports a corrupt store as corrupt, never as missing credentials", () => {
    const result = probeAuth({}, NOW, "corrupt");
    expect(result.health).toBe("fail");
    expect(result.summary).toContain("CORRUPT");
    expect(result.summary).not.toContain("no credentials");
    expect(result.detail.join("\n")).toContain("repair auth.json");
  });

  it("keeps an absent store reading as no credentials, not as corruption", () => {
    const result = probeAuth({}, NOW, "absent");
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("no credentials");
  });

  it("carries the store's health from the seams into the report", () => {
    const report = buildReport(makeSeams({ auth: {}, authHealth: "corrupt" }));
    const auth = report.probes.find((probe) => probe.id === "auth");
    expect(auth?.health).toBe("fail");
    expect(auth?.summary).toContain("CORRUPT");
  });
});

describe("probeCheapQuery + probeCheapFailures", () => {
  it("is ok when a cheap provider is authed", () => {
    const auth: AuthMap = { "kimi-coding": { type: "api_key", key: "k" } };
    const result = probeCheapQuery(auth, NOW, CATALOG);
    expect(result.health).toBe("ok");
    expect(result.summary).toContain("kimi-coding");
  });

  it("warns when no cheap provider is authed", () => {
    const result = probeCheapQuery({}, NOW, CATALOG);
    expect(result.health).toBe("warn");
    expect(result.detail.join(" ")).toContain("kimi-coding");
  });

  it("is ok with an empty failure ring", () => {
    expect(probeCheapFailures([], NOW).health).toBe("ok");
  });

  it("warns and lists recent background-LLM failures newest-first", () => {
    const result = probeCheapFailures(
      [
        { provider: "kimi-coding", reason: "timeout", timestamp: NOW - 300_000 },
        { provider: "openrouter", reason: "exit", timestamp: NOW - 60_000 },
      ],
      NOW,
    );
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("2 recent failure");
    expect(result.detail[0]).toContain("openrouter: exit");
  });
});

describe("probeRtk", () => {
  it("is ok when the binary resolves", () => {
    const result = probeRtk("rtk", () => true);
    expect(result.health).toBe("ok");
    expect(result.summary).toContain("on PATH");
  });

  it("warns when the binary is missing", () => {
    const result = probeRtk("rtk", () => false);
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("not found");
  });
});

describe("probeMcp", () => {
  it("is ok when no servers are configured", () => {
    expect(probeMcp(undefined, "personal", () => true).health).toBe("ok");
    expect(probeMcp(profileWith({}), "personal", () => true).health).toBe("ok");
  });

  it("classifies reachable, missing, disabled, gated, remote, and malformed servers", () => {
    const profile = profileWith({
      live: { command: "live-mcp" },
      dead: { command: "missing-mcp" },
      off: { command: "x", enabled: false },
      elsewhere: { command: "y", profiles: ["work"] },
      cloud: { url: "https://example.com/mcp" },
      broken: { foo: "bar" },
    });
    const rows = mcpRows(profile, "personal", (b) => b === "live-mcp");
    const byName = new Map(rows.map((r) => [r.name, r.state]));
    expect(byName.get("live")).toBe("reachable");
    expect(byName.get("dead")).toBe("missing");
    expect(byName.get("off")).toBe("disabled");
    expect(byName.get("elsewhere")).toBe("gated");
    expect(byName.get("cloud")).toBe("remote");
    expect(byName.get("broken")).toBe("malformed");
  });

  it("warns when an active server's command is not on PATH", () => {
    const profile = profileWith({ dead: { command: "missing-mcp" } });
    const result = probeMcp(profile, "personal", () => false);
    expect(result.health).toBe("warn");
    expect(result.summary).toBe("0/1 reachable");
    expect(result.detail.join("\n")).toContain("not found on PATH");
  });
});

describe("probeProfiles", () => {
  it("is ok when state and all profiles parse", () => {
    const result = probeProfiles(["personal", "work"], () => ({ name: "x" }), "ok");
    expect(result.health).toBe("ok");
  });

  it("fails when state.json is corrupt", () => {
    const result = probeProfiles([], () => undefined, "corrupt");
    expect(result.health).toBe("fail");
    expect(result.detail.join("\n")).toContain("CORRUPT");
  });

  it("fails and names a profile that will not parse", () => {
    const result = probeProfiles(["good", "broken"], goodOnly, "ok");
    expect(result.health).toBe("fail");
    expect(result.detail.join("\n")).toContain('profile "broken"');
  });

  it("treats an absent state.json as a first run, not a fault", () => {
    const result = probeProfiles([], () => undefined, "absent");
    expect(result.health).toBe("ok");
    expect(result.detail.join("\n")).toContain("first run");
  });
});

describe("probeConfig", () => {
  it("is ok with a neutral summary when there is no active profile file", () => {
    const result = probeConfig(undefined, NO_RESOURCES);
    expect(result.health).toBe("ok");
    expect(result.summary).toContain("no active profile");
  });

  it("is ok when every setting is valid", () => {
    const raw = { approval: { posture: "copilot" }, sandbox: { mode: "enforce" } };
    const result = probeConfig(raw, NO_RESOURCES);
    expect(result.health).toBe("ok");
    expect(result.summary).toBe("all settings valid");
    expect(result.detail).toEqual([]);
  });

  it("surfaces a bad enum value with the key, the problem, and the default it fell to", () => {
    const result = probeConfig({ approval: { posture: "autopilto" } }, NO_RESOURCES);
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("1 bad value");
    const text = result.detail.join("\n");
    expect(text).toContain("approval.posture");
    expect(text).toContain("autopilto");
    expect(text).toContain('using default "suggest"');
  });

  it("surfaces a bad numeric value (non-positive loopguard budget)", () => {
    const result = probeConfig({ loopguard: { budgetUsd: -5 } }, NO_RESOURCES);
    expect(result.health).toBe("warn");
    expect(result.detail.join("\n")).toContain("loopguard.budgetUsd");
  });

  it("accepts a present-and-valid value and ignores absent keys", () => {
    const result = probeConfig({ sandbox: { mode: "shadow" } }, NO_RESOURCES);
    expect(result.health).toBe("ok");
  });

  it("flags an unknown top-level key as an advisory warn (never a fail, never rolled up as ok)", () => {
    const result = probeConfig({ aproval: { posture: "suggest" } }, NO_RESOURCES);
    // "warn", not "ok": renderReport folds an "ok" probe into a one-line group
    // summary and drops its detail — an unknown key must warn so the key it
    // names actually reaches the text report. Not "fail" either: an unknown
    // key alone never fails the report (see the README's "advisory" promise).
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("1 unknown key");
    expect(result.detail.join("\n")).toContain('unknown key "aproval"');
  });

  it("never flags $schema or a known key as unknown", () => {
    const raw = { $schema: "https://example/schema.json", approval: { posture: "suggest" } };
    const result = probeConfig(raw, NO_RESOURCES);
    expect(result.detail.join("\n")).not.toContain("unknown key");
  });

  it("surfaces a dangling permissions ruleset reference against a known set", () => {
    const result = probeConfig(
      { permissions: "strct" },
      { rulesets: ["personal", "work"], themes: undefined, extensions: undefined },
    );
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("1 dangling reference");
    expect(result.detail.join("\n")).toContain('permissions ruleset "strct" not found');
  });

  it("surfaces a dangling theme and a dangling extension whitelist entry", () => {
    const result = probeConfig(
      { theme: "mapel", extensions: { enabled: ["sypi-typo"], disabled: ["sypi-doctor"] } },
      { rulesets: undefined, themes: ["maple"], extensions: ["sypi-doctor", "sypi-mcp"] },
    );
    expect(result.health).toBe("warn");
    const text = result.detail.join("\n");
    expect(text).toContain('theme "mapel" not found');
    expect(text).toContain('extensions.enabled "sypi-typo"');
    // A real extension in the disabled list is NOT dangling.
    expect(text).not.toContain('extensions.disabled "sypi-doctor"');
  });

  it("skips a dangling-ref check when the resource set is unknown or empty (no false positives)", () => {
    expect(probeConfig({ permissions: "anything" }, NO_RESOURCES).health).toBe("ok");
    expect(
      probeConfig(
        { permissions: "anything" },
        { rulesets: [], themes: undefined, extensions: undefined },
      ).health,
    ).toBe("ok");
  });

  it("rolls a bad config value into the overall report as a distinct warn probe", () => {
    const report = buildReport(makeSeams({ activeProfileRaw: { sandbox: { mode: "sideways" } } }));
    expect(report.overall).toBe("warn");
    const config = report.probes.find((p) => p.id === "config");
    expect(config?.health).toBe("warn");
    expect(renderReport(report)).toContain("sandbox.mode");
  });

  it("names the offending key in the rendered text report, not just a count (an unknown key with nothing else wrong)", () => {
    const report = buildReport(
      makeSeams({ activeProfileRaw: { aproval: { posture: "suggest" } } }),
    );
    const config = report.probes.find((p) => p.id === "config");
    expect(config?.health).toBe("warn");
    const text = renderReport(report);
    // Before this fix an "ok"-health config probe was folded into the
    // "runtime: ..." group summary, so the report said something was off
    // without ever naming what — a summary count with no reachable detail.
    expect(text).toContain('unknown key "aproval"');
  });
});

describe("probeSandbox", () => {
  const macos = FULL_SANDBOX_SUPPORT;
  const shadow: SandboxResolution = {
    kind: "active",
    config: { mode: "shadow", approval: "never", trustedFolders: [] },
  };
  const enforce: SandboxResolution = {
    kind: "active",
    config: { mode: "enforce", approval: "never", trustedFolders: [] },
  };

  it("reports a platform with no boundary as unavailable, never as on", () => {
    for (const platform of ["linux", "win32"] as const) {
      const result = probeSandbox(sandboxSupport(platform), { kind: "off" });
      expect(result.health).toBe("ok");
      expect(result.summary).toContain("unavailable");
      expect(result.summary).toContain("nothing is enforced");
      expect(result.detail.join("\n")).toContain("does not constrain extension code");
    }
  });

  it("warns when the profile asks for a sandbox the platform does not provide", () => {
    const result = probeSandbox(sandboxSupport("linux"), enforce);
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("enforce blocked");
    expect(result.summary).toContain("unavailable");
  });

  it("reports partial enforcement without presenting it as full or unavailable", () => {
    const partial = sandboxSupport("darwin", {
      seatbelt: () => ({ enforcement: "partial", detail: "test boundary gap" }),
    });
    const result = probeSandbox(partial, enforce);
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("partial");
    expect(result.summary).not.toContain("unavailable");
  });

  it("states coverage along its real dimensions on macOS, not a bare boolean", () => {
    const result = probeSandbox(macos, shadow);
    expect(result.health).toBe("ok");
    expect(result.summary).toContain("report-only");
    const text = result.detail.join("\n");
    expect(text).toContain("bash tool only"); // tool scope
    expect(text).toContain("file writes only"); // operation scope
    expect(text).toContain("deprecated"); // sandbox-exec deprecation disclosed
    expect(text).toContain("does not constrain extension code"); // universal limit
  });

  it("distinguishes enforce from shadow", () => {
    const result = probeSandbox(macos, enforce);
    expect(result.health).toBe("ok");
    expect(result.summary).toContain("enforce");
    expect(result.summary).not.toContain("report-only");
  });

  it("reports mode off with the coverage it would have, not silence", () => {
    const result = probeSandbox(macos, { kind: "off" });
    expect(result.health).toBe("ok");
    expect(result.summary).toContain("no kernel boundary");
    expect(result.detail.join("\n")).toContain("does not constrain extension code");
  });

  it("warns on a malformed sandbox field that fell back to shadow", () => {
    const result = probeSandbox(macos, {
      kind: "invalid",
      config: { mode: "shadow", approval: "never", trustedFolders: [] },
    });
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("report-only");
  });
});

describe("probeGate + probeScratch", () => {
  it("reports a discovered gate as ok", () => {
    const result = probeGate(FOUND_GATE);
    expect(result.health).toBe("ok");
    expect(result.summary).toBe("npm run check");
  });

  it("warns when no gate is discovered", () => {
    expect(probeGate(NO_GATE).health).toBe("warn");
  });

  it("is ok under the scratch threshold and warns over it", () => {
    expect(probeScratch({ bytes: 1024, sessions: 2, truncated: false }).health).toBe("ok");
    const big = probeScratch({ bytes: 600 * 1024 * 1024, sessions: 40, truncated: false });
    expect(big.health).toBe("warn");
  });
});

describe("probeCodegraph", () => {
  it("warns when no index has ever been built", () => {
    const result = probeCodegraph({ present: false, builtAt: 0, files: 0, defs: 0, refs: 0 }, NOW);
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("no index built");
  });

  it("is ok with entry count + age for a fresh index", () => {
    const result = probeCodegraph(
      { present: true, builtAt: NOW - 5 * 60_000, files: 12, defs: 40, refs: 90 },
      NOW,
    );
    expect(result.health).toBe("ok");
    expect(result.summary).toContain("40 symbol(s)");
    expect(result.summary).toContain("12 file(s)");
    expect(result.summary).toContain("5m ago");
  });

  it("warns when a present index is stale (older than 24h)", () => {
    const result = probeCodegraph(
      { present: true, builtAt: NOW - 25 * 60 * 60_000, files: 1, defs: 1, refs: 1 },
      NOW,
    );
    expect(result.health).toBe("warn");
    expect(result.detail.join("\n")).toContain("refresh");
  });
});

describe("runtime, extension, roster, and tool facts", () => {
  it("shows stable identity, version, cwd, profile, and state facts", () => {
    const result = probeRuntime(makeSeams().runtime);
    expect(result.summary).toContain("sypi 0.2.0");
    expect(result.summary).toContain("cwd /work/repo");
    expect(result.summary).toContain("profile personal");
    expect(result.summary).toContain("state /state/state.json");
  });

  it("reports loaded doctor plus installed extension package count", () => {
    expect(probeExtensions(["sypi-doctor", "sypi-tools"]).summary).toContain("sypi-doctor loaded");
    const unreadable = probeExtensions(undefined);
    expect(unreadable.health).toBe("warn");
    expect(unreadable.detail.join(" ")).toContain("next:");
  });

  it("reports unknown roster tools with a direct correction action", () => {
    const result = probeRoster({
      agents: 3,
      toolNames: ["read"],
      issues: ['roster: quick.md — unknown tool "atlasian"'],
    });
    expect(result.health).toBe("warn");
    expect(result.detail.join("\n")).toContain('unknown tool "atlasian"');
    expect(result.detail.join("\n")).toContain("next:");
  });

  it("warns when the host does not expose live tool availability", () => {
    const result = probeRoster({ agents: 3, issues: [], toolNames: undefined });
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("live tool list unavailable");
  });

  it("reports launch-policy failures separately from roster shape", () => {
    const result = probeRoster({
      agents: 3,
      toolNames: ["read", "bash"],
      issues: [],
      launchChecked: true,
      launchIssues: ['launch: builder — no available provider for agent "builder"'],
    });
    expect(result.health).toBe("warn");
    expect(result.detail.join("\n")).toContain("launch policy cannot start every loaded role");
    expect(result.detail.join("\n")).toContain('no available provider for agent "builder"');
  });
});

describe("probeTerminal", () => {
  it("explains that NO_COLOR=0 still disables colors and gives a relaunch command", () => {
    const result = probeTerminal({
      colorDepth: "none",
      noColor: true,
      kitty: true,
      tty: true,
      term: "xterm-kitty",
      colorTerm: "",
      termProgram: "kitty",
    });
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("kitty · none");
    expect(result.detail.join("\n")).toContain("including 0");
    expect(result.detail.join("\n")).toContain("env -u NO_COLOR sypi");
  });

  it("flags a degraded terminal capability and exposes the raw hints", () => {
    const result = probeTerminal({
      colorDepth: "16color",
      noColor: false,
      kitty: false,
      tty: true,
      term: "xterm",
      colorTerm: "",
      termProgram: "",
    });
    expect(result.health).toBe("warn");
    expect(result.detail.join("\n")).toContain("TERM=xterm");
    expect(result.detail.join("\n")).toContain("check TERM and COLORTERM");
  });

  it("recognizes Kitty's truecolor hints", () => {
    const result = probeTerminal(
      readTerminalEnvironment(
        { TERM: "xterm-kitty", TERM_PROGRAM: "kitty", KITTY_WINDOW_ID: "42" },
        true,
      ),
    );
    expect(result.health).toBe("ok");
    expect(result.summary).toBe("kitty · truecolor · tty");
  });
});

describe("prompt cache audit", () => {
  it("reports byte-free causes and the inspection path", () => {
    const result = probePromptCacheAudit({
      turn: 4,
      findings: 2,
      high: 1,
      medium: 0,
      advisory: 1,
      worst: "high",
      issues: [
        {
          severity: "high",
          message:
            "system prompt contains a calendar date; it can change between turns and reduce prefix-cache reuse",
        },
        {
          severity: "advisory",
          message:
            "tool definitions are not name-sorted; serialization order changes cache-prefix bytes",
        },
      ],
    });
    expect(result.health).toBe("warn");
    expect(result.summary).toContain("2 findings on turn 4");
    expect(result.detail).toContain(
      "system prompt contains a calendar date; it can change between turns and reduce prefix-cache reuse",
    );
    expect(result.detail.at(-1)).toContain("run /tokens");
  });

  it("gives a useful next action before the first audit", () => {
    const result = probePromptCacheAudit(undefined);
    expect(result.health).toBe("ok");
    expect(result.summary).toBe("not checked this session");
    expect(result.detail[0]).toContain("run a command");
  });
});

describe("buildReport + renderReport (acceptance scenarios)", () => {
  it("surfaces a missing rtk, an expired token, and an unreachable MCP in one report", () => {
    const report = buildReport(
      makeSeams({
        auth: { xai: { type: "oauth", access: "t", expires: NOW - 1_000 } },
        rtkBinary: "rtk",
        binaryExists: (b) => b !== "rtk" && b !== "missing-mcp",
        activeProfile: { name: "personal", mcp: { dead: { command: "missing-mcp" } } },
      }),
    );
    // Expired-only token => auth fails => overall fails.
    expect(report.overall).toBe("fail");
    const text = renderReport(report);
    expect(text).toContain("rtk not found");
    expect(text).toContain("expired and no refresh");
    expect(text).toContain("missing-mcp not found on PATH");
    // Header carries the rolled-up glyph + status word.
    expect(text.startsWith(`${GLYPH.fail} sypi doctor — FAIL`)).toBe(true);
  });

  it("renders a clean box as OK with a check glyph header and one summary line", () => {
    // Default fixture auth is a valid kimi-coding OAuth cred, which satisfies
    // both the auth probe and the cheap-provider catalog, so every probe is ok.
    const report = buildReport(makeSeams());
    expect(report.overall).toBe("ok");
    expect(report.probes).toHaveLength(16);
    const text = renderReport(report);
    expect(text.startsWith(`${GLYPH.ok} sypi doctor — OK`)).toBe(true);
    expect(text).toContain(`${GLYPH.ok} runtime: sypi 0.2.0`);
    expect(text).toContain(`${GLYPH.ok} capabilities: sypi-doctor loaded`);
    expect(text).toContain(`${GLYPH.ok} providers:`);
    expect(text).toContain(`${GLYPH.ok} workspace:`);
  });

  it("skips ok probes but keeps full warn/fail detail, with a singular summary", () => {
    const report: DoctorReport = {
      generatedAt: NOW,
      overall: "fail",
      probes: [
        { id: "a", title: "Alpha", health: "ok", summary: "fine", detail: ["hidden detail"] },
        { id: "b", title: "Beta", health: "warn", summary: "wobbly", detail: ["tighten it"] },
        { id: "c", title: "Gamma", health: "fail", summary: "broken", detail: [] },
      ],
    };
    const text = renderReport(report);
    expect(text).not.toContain("Alpha");
    expect(text).not.toContain("hidden detail");
    expect(text).toContain(`${GLYPH.warn} Beta: wobbly`);
    expect(text).toContain("    tighten it");
    expect(text).toContain(`${GLYPH.fail} Gamma: broken`);
    expect(text.split("\n").at(-1)).toBe(`${GLYPH.fail} Gamma: broken`);
  });

  it("omits the summary line when no probe is ok", () => {
    const report: DoctorReport = {
      generatedAt: NOW,
      overall: "fail",
      probes: [{ id: "a", title: "Alpha", health: "fail", summary: "broken", detail: [] }],
    };
    expect(renderReport(report)).not.toContain("OK\n");
    expect(renderReport(report).split("\n").at(-1)).toBe(`${GLYPH.fail} Alpha: broken`);
  });

  it("reads its clock exactly once (generatedAt is the seams' now)", () => {
    let calls = 0;
    const report = buildReport(
      makeSeams({
        now: () => {
          calls += 1;
          return NOW;
        },
      }),
    );
    expect(calls).toBe(1);
    expect(report.generatedAt).toBe(NOW);
  });
});

describe("collect seams (impure, read-only)", () => {
  it("defaultBinaryExists resolves an absolute executable and rejects nonsense", () => {
    expect(defaultBinaryExists("")).toBe(false);
    expect(defaultBinaryExists(process.execPath)).toBe(true);
    expect(defaultBinaryExists("/nonexistent/definitely/not/here")).toBe(false);
  });

  it("readStateHealth distinguishes absent, ok, and corrupt", () => {
    const dir = mkdtempSync(join(tmpdir(), "doctor-state-"));
    expect(readStateHealth(join(dir, "missing.json"))).toBe("absent");
    const ok = join(dir, "ok.json");
    writeFileSync(ok, '{"activeProfile":"personal"}');
    expect(readStateHealth(ok)).toBe("ok");
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{ not json ");
    expect(readStateHealth(bad)).toBe("corrupt");
  });

  it("measureScratch sums file sizes and counts session dirs", () => {
    const root = mkdtempSync(join(tmpdir(), "doctor-scratch-"));
    const a = join(root, "sessionA");
    const b = join(root, "sessionB");
    mkdirSync(a);
    mkdirSync(b);
    writeFileSync(join(a, "f1"), "x".repeat(100));
    writeFileSync(join(b, "f2"), "y".repeat(50));
    const usage = measureScratch(root);
    expect(usage.sessions).toBe(2);
    expect(usage.bytes).toBe(150);
    expect(usage.truncated).toBe(false);
  });

  it("measureScratch returns zeros for an absent root", () => {
    const usage = measureScratch(join(tmpdir(), "doctor-nope-does-not-exist"));
    expect(usage).toEqual({ bytes: 0, sessions: 0, truncated: false });
  });

  it("realSeams gathers a coherent snapshot without throwing", () => {
    const seams = realSeams(process.cwd());
    expect(typeof seams.rtkBinary).toBe("string");
    expect(Array.isArray(seams.profileNames)).toBe(true);
    expect(seams.gate.source).toBeDefined();
    expect(seams.configResources).toBeDefined();
  });

  it("realSeams does not create an absent state root", () => {
    const before = process.env["SYPI_CODING_AGENT_DIR"];
    const stateRoot = join(mkdtempSync(join(tmpdir(), "doctor-read-only-")), "missing-state");
    process.env["SYPI_CODING_AGENT_DIR"] = stateRoot;
    try {
      realSeams(process.cwd(), []);
      expect(existsSync(stateRoot)).toBe(false);
    } finally {
      if (before === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
      else process.env["SYPI_CODING_AGENT_DIR"] = before;
    }
  });

  it("readProfileRaw returns undefined for a profile that does not exist", () => {
    expect(readProfileRaw("this-profile-does-not-exist-xyz")).toBeUndefined();
  });

  it("listInstalledExtensions enumerates this package's extensions, including sypi-doctor", () => {
    const names = listInstalledExtensions();
    expect(names).toBeDefined();
    expect(names).toContain("sypi-doctor");
  });

  it("readCodegraphSnapshot reports absent for a repo never indexed", () => {
    createHarness(); // temp PI_CODING_AGENT_DIR
    const dir = mkdtempSync(join(tmpdir(), "doctor-codegraph-"));
    expect(readCodegraphSnapshot(dir).present).toBe(false);
  });

  it("readCodegraphSnapshot reads entry counts + builtAt off the persisted index file", () => {
    createHarness(); // temp PI_CODING_AGENT_DIR
    const dir = mkdtempSync(join(tmpdir(), "doctor-codegraph-"));
    const cgDir = join(getAgentDir(), "codegraph");
    mkdirSync(cgDir, { recursive: true });
    writeFileSync(
      join(cgDir, `${projectSlug(dir)}.json`),
      JSON.stringify({ defs: [1, 2], refs: [1], files: ["a.ts"], builtAt: 1_700_000_000_000 }),
    );
    const snapshot = readCodegraphSnapshot(dir);
    expect(snapshot).toEqual({
      present: true,
      builtAt: 1_700_000_000_000,
      files: 1,
      defs: 2,
      refs: 1,
    });
  });
});

describe("Settings Diagnostics facts", () => {
  it("keeps its runtime owner in the product package on the public board API", () => {
    const source = readFileSync(
      new URL(
        "../../../../packages/coding-agent/src/modes/interactive/components/doctor-diagnostics-workspace.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("ctx.ui.runBoard");
    expect(existsSync(new URL("./src/settings-board.ts", import.meta.url))).toBe(false);
    expect(existsSync(new URL("./src/settings.ts", import.meta.url))).toBe(false);
  });

  it("uses text and glyph severity, collapsing only healthy groups", () => {
    const workspace = diagnosticsWorkspace({
      generatedAt: NOW,
      overall: "warn",
      probes: [
        { id: "runtime", title: "runtime", health: "ok", summary: "ready", detail: [] },
        {
          id: "auth",
          title: "provider auth",
          health: "warn",
          summary: "partial",
          detail: ["next: sign in to one provider"],
        },
        { id: "gate", title: "gate", health: "fail", summary: "missing", detail: [] },
      ],
    });
    const runtime = workspace.groups.find((group) => group.id === "runtime");
    const connectivity = workspace.groups.find((group) => group.id === "connectivity");
    const workspaceGroup = workspace.groups.find((group) => group.id === "workspace");
    expect(runtime?.collapsed).toBe(true);
    expect(connectivity?.collapsed).toBe(false);
    expect(connectivity?.rows[0]).toMatchObject({ label: "warning", severity: "warn" });
    expect(connectivity?.rows[0]?.glyph).not.toBe("");
    expect(connectivity?.rows[0]?.nextAction).toBe("next: sign in to one provider");
    expect(workspaceGroup?.rows[0]).toMatchObject({ label: "failed", severity: "fail" });
  });

  it("rechecks through the supplied read-only doctor seam", () => {
    const workspace = diagnosticsWorkspace(buildReport(makeSeams({ auth: {} })));
    expect(workspace.generatedAt).toBe(NOW);
    expect(workspace.groups.length).toBeGreaterThan(0);
  });

  it("keeps healthy groups compact and exposes affected evidence in the Settings route", () => {
    const items = diagnosticsItems(
      diagnosticsWorkspace({
        generatedAt: NOW,
        overall: "warn",
        probes: [
          { id: "runtime", title: "runtime", health: "ok", summary: "ready", detail: [] },
          {
            id: "auth",
            title: "provider auth",
            health: "warn",
            summary: "partial",
            detail: ["next: sign in to one provider"],
          },
        ],
      }),
    );
    expect(items[0]?.description).toBe("1 check");
    // The row label carries the severity word; the summary repeats only the glyph.
    expect(items[1]?.description).not.toContain("warning");
    expect(items[1]?.description).toContain("partial");
    expect(items[1]?.detail).toEqual(expect.arrayContaining(["  next: sign in to one provider"]));
  });

  it("routes /doctor through the package-owned centered board host", async () => {
    const h = createHarness();
    await h.load((api) => registerDoctor(api, () => makeSeams()));
    await h.runCommand("doctor");
    // The large frame gives the dense diagnostics surface room for its detail
    // rows while the title and legend prove it is still a centered board.
    expect(h.boardFrames).toHaveLength(1);
    expect(h.boardFrames[0]?.size).toBe("large");
    expect(h.boardFrames[0]?.title).toBe("health check");
    expect(h.boardFrames[0]?.legend?.[0]).toContain("q/esc");
  });

  it("keeps centered board inspection and recheck reachable by keyboard and pointer", () => {
    const theme: SelectListTheme = {
      selectedPrefix: (text) => text,
      selectedText: (text) => text,
      description: (text) => text,
      scrollInfo: (text) => text,
      noMatch: (text) => text,
    };
    const items = [
      {
        value: "runtime",
        label: "Runtime",
        description: "warning: partial",
        severity: "warn" as const,
        detail: ["warning: runtime", "  partial"],
      },
    ];
    let rechecks = 0;
    let closed = 0;
    const board = createDiagnosticsBoard(
      items,
      () => {
        rechecks += 1;
        return items;
      },
      theme,
      () => {
        closed += 1;
      },
    );

    board.handleInput("\x1b[B");
    board.handleInput("\r");
    expect(board.render(80)).toContain("  partial");
    expect(board.currentHint()).toContain("back");
    board.handleInput("\r");

    const regions: Array<{ handlePointer(intent: PointerIntent): void }> = [];
    const context: RenderContext = {
      publish: (region) => {
        regions.push(region);
      },
      offset: () => context,
    };
    board.render(80, context);
    regions[1]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(board.render(80)).toContain("  partial");
    board.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });

    regions.length = 0;
    board.render(80, context);
    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(rechecks).toBe(1);
    regions.length = 0;
    board.render(80, context);
    regions[0]?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    board.handleInput("\r");
    expect(board.render(80)).toContain("  partial");
    board.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });
    expect(closed).toBe(0);
  });
});
