/**
 * sypi-osc tests: the pure pieces (escape builders, capability detection,
 * profile config, citation linkify) and the event wiring (per-capability
 * registration, the interactive gate, per-event profile toggles, exit status).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isStaleContextError } from "../../core/stale.ts";
import { profilePath } from "../../core/profile.ts";
import { createHarness } from "../../test/harness.ts";
import {
  allDisabled,
  DEFAULT_CONFIG,
  type OscConfig,
  readOscConfig,
  resolveConfig,
} from "./config.ts";
import { linkifyCitations } from "./linkify.ts";
import {
  commandFinishedMark,
  hyperlink,
  outputMark,
  progressClear,
  progressIndeterminate,
  promptMark,
} from "./osc.ts";
import { detectTerminal, type TerminalCaps } from "./terminal.ts";
import { createOscExtension } from "./index.ts";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const OSC = `${ESC}]`;
const ST = `${ESC}${String.fromCharCode(0x5c)}`;

const ALL_ON: TerminalCaps = { hyperlinks: true, marks: true, progress: true };
const ALL_OFF: TerminalCaps = { hyperlinks: false, marks: false, progress: false };

describe("osc builders", () => {
  it("frames OSC 8 hyperlinks with an empty id slot and a closing sequence", () => {
    expect(hyperlink("file:///a/b.ts", "b.ts:5")).toBe(
      `${OSC}8;;file:///a/b.ts${ST}b.ts:5${OSC}8;;${ST}`,
    );
  });

  it("emits ST-terminated OSC 133 prompt and output marks", () => {
    expect(promptMark()).toBe(`${OSC}133;A${ST}`);
    expect(outputMark()).toBe(`${OSC}133;C${ST}`);
  });

  it("carries the exit status in the OSC 133;D finished mark", () => {
    expect(commandFinishedMark(0)).toBe(`${OSC}133;D;0${ST}`);
    expect(commandFinishedMark(2)).toBe(`${OSC}133;D;2${ST}`);
  });

  it("clamps a malformed exit code to a well-formed non-zero status", () => {
    expect(commandFinishedMark(-1)).toBe(`${OSC}133;D;1${ST}`);
    expect(commandFinishedMark(1.5)).toBe(`${OSC}133;D;1${ST}`);
  });

  it("emits BEL-terminated OSC 9;4 progress set and clear", () => {
    expect(progressIndeterminate()).toBe(`${OSC}9;4;3;0${BEL}`);
    expect(progressClear()).toBe(`${OSC}9;4;0;0${BEL}`);
  });

  it("never embeds a literal control byte other than the intended escapes", () => {
    // The visible payload of each sequence is plain ASCII; only ESC/BEL appear.
    for (const s of [promptMark(), progressIndeterminate(), hyperlink("x", "y")]) {
      for (const ch of s) {
        const code = ch.charCodeAt(0);
        const ok = code >= 0x20 || ch === ESC || ch === BEL;
        expect(ok).toBe(true);
      }
    }
  });
});

describe("detectTerminal", () => {
  it("returns all-off when stdout is not a TTY", () => {
    expect(detectTerminal({ TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app" }, false)).toEqual(
      ALL_OFF,
    );
  });

  it("returns all-off for TERM=dumb or empty TERM even on a TTY", () => {
    expect(detectTerminal({ TERM: "dumb" }, true)).toEqual(ALL_OFF);
    expect(detectTerminal({}, true)).toEqual(ALL_OFF);
  });

  it("honors the SYPI_OSC=off kill switch", () => {
    const env = { TERM: "xterm-256color", TERM_PROGRAM: "WezTerm", SYPI_OSC: "off" };
    expect(detectTerminal(env, true)).toEqual(ALL_OFF);
  });

  it("enables all three for WezTerm", () => {
    expect(detectTerminal({ TERM: "xterm-256color", TERM_PROGRAM: "WezTerm" }, true)).toEqual(
      ALL_ON,
    );
  });

  it("enables hyperlinks + marks but NOT progress for iTerm2", () => {
    expect(detectTerminal({ TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app" }, true)).toEqual({
      hyperlinks: true,
      marks: true,
      progress: false,
    });
  });

  it("enables nothing for Apple Terminal (the deliberate holdout)", () => {
    expect(
      detectTerminal({ TERM: "xterm-256color", TERM_PROGRAM: "Apple_Terminal" }, true),
    ).toEqual(ALL_OFF);
  });

  it("enables all three for Windows Terminal via WT_SESSION", () => {
    expect(detectTerminal({ TERM: "xterm-256color", WT_SESSION: "abc" }, true)).toEqual(ALL_ON);
  });

  it("detects kitty by TERM and enables all three", () => {
    expect(detectTerminal({ TERM: "xterm-kitty" }, true)).toEqual(ALL_ON);
  });

  it("enables hyperlinks + marks for a VTE terminal, no progress", () => {
    expect(detectTerminal({ TERM: "xterm-256color", VTE_VERSION: "6003" }, true)).toEqual({
      hyperlinks: true,
      marks: true,
      progress: false,
    });
  });

  it("enables only hyperlinks for Konsole (no marks, no progress)", () => {
    expect(detectTerminal({ TERM: "xterm-256color", KONSOLE_VERSION: "220400" }, true)).toEqual({
      hyperlinks: true,
      marks: false,
      progress: false,
    });
  });
});

describe("config", () => {
  it("defaults every toggle off", () => {
    expect(DEFAULT_CONFIG).toEqual({ hyperlinks: false, marks: false, progress: false });
    expect(resolveConfig(undefined)).toEqual(DEFAULT_CONFIG);
  });

  it("merges a partial raw config over the defaults", () => {
    expect(resolveConfig({ marks: true })).toEqual({
      hyperlinks: false,
      marks: true,
      progress: false,
    });
  });

  it("allDisabled reflects whether anything is on", () => {
    expect(allDisabled(DEFAULT_CONFIG)).toBe(true);
    expect(allDisabled({ hyperlinks: false, marks: true, progress: false })).toBe(false);
  });

  it("reads the osc key off the active profile file", () => {
    const h = createHarness();
    writeFileSync(
      profilePath("personal"),
      JSON.stringify({ osc: { marks: true, progress: true } }),
    );
    expect(readOscConfig(h.cwd)).toEqual({ hyperlinks: false, marks: true, progress: true });
  });

  it("honors project toggles only when trusted", () => {
    const h = createHarness();
    const dir = resolve(h.cwd, ".sypi");
    mkdirSync(dir);
    writeFileSync(resolve(dir, "profile.json"), JSON.stringify({ osc: { marks: true } }));
    expect(readOscConfig(h.cwd, false)).toEqual(DEFAULT_CONFIG);
    expect(readOscConfig(h.cwd, true).marks).toBe(true);
  });

  it("falls back to all-off when the profile has no osc key", () => {
    const h = createHarness();
    writeFileSync(profilePath("personal"), JSON.stringify({ theme: "maple" }));
    expect(readOscConfig(h.cwd)).toEqual(DEFAULT_CONFIG);
  });

  it("falls back to all-off when the osc key is malformed", () => {
    const h = createHarness();
    writeFileSync(profilePath("personal"), JSON.stringify({ osc: { marks: "yes" } }));
    expect(readOscConfig(h.cwd)).toEqual(DEFAULT_CONFIG);
  });
});

describe("linkifyCitations", () => {
  const cwd = "/proj";

  it("wraps an in-project path:line in an OSC 8 file:// hyperlink", () => {
    const out = linkifyCitations("see core/app.ts:12 for details", cwd);
    const uri = encodeURI(`file://${resolve(cwd, "core/app.ts")}`);
    expect(out).toBe(`see ${hyperlink(uri, "core/app.ts:12")} for details`);
  });

  it("keeps the visible text as path:line (only wraps it)", () => {
    const out = linkifyCitations("core/app.ts:12", cwd);
    expect(out).toContain("core/app.ts:12");
    expect(out.startsWith(`${OSC}8;;`)).toBe(true);
  });

  it("links a path:line:col but preserves the column in the visible text", () => {
    const out = linkifyCitations("core/app.ts:12:5", cwd);
    const uri = encodeURI(`file://${resolve(cwd, "core/app.ts")}`);
    expect(out).toBe(hyperlink(uri, "core/app.ts:12:5"));
  });

  it("does NOT link out-of-project or escaping paths", () => {
    expect(linkifyCitations("/etc/other.ts:3", cwd)).toBe("/etc/other.ts:3");
    expect(linkifyCitations("../secret.ts:9", cwd)).toBe("../secret.ts:9");
  });

  it("ignores URLs, clock times and version numbers (tight matcher)", () => {
    const text = "site.com:8080 at 9:45 using v1.2:3";
    expect(linkifyCitations(text, cwd)).toBe(text);
  });

  it("skips text that already carries an ESC byte, unchanged", () => {
    const text = `${ESC}[31mcore/app.ts:1${ESC}[0m`;
    expect(linkifyCitations(text, cwd)).toBe(text);
  });

  it("skips oversized text without scanning", () => {
    const big = `core/app.ts:1 ${"x".repeat(300_000)}`;
    expect(linkifyCitations(big, cwd)).toBe(big);
  });
});

/** Load the extension with injected deps and a write-capture array. */
function loadOsc(
  h: ReturnType<typeof createHarness>,
  caps: TerminalCaps,
  config: OscConfig,
): string[] {
  const writes: string[] = [];
  createOscExtension(h.pi, {
    write: (bytes) => writes.push(bytes),
    caps,
    readConfig: () => config,
  });
  return writes;
}

describe("createOscExtension wiring", () => {
  it("emits OSC 133 prompt+output marks at turn_start on a supporting terminal", async () => {
    const h = createHarness();
    const writes = loadOsc(h, ALL_ON, { hyperlinks: false, marks: true, progress: false });
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 0 });
    expect(writes).toEqual([promptMark() + outputMark()]);
  });

  it("emits an OSC 133;D exit status at turn_end, non-zero when a tool errored", async () => {
    const h = createHarness();
    const writes = loadOsc(h, ALL_ON, { hyperlinks: false, marks: true, progress: false });
    await h.emit("turn_end", { type: "turn_end", turnIndex: 0, message: {}, toolResults: [] });
    await h.emit("turn_end", {
      type: "turn_end",
      turnIndex: 1,
      message: {},
      toolResults: [{ isError: true }],
    });
    expect(writes).toEqual([commandFinishedMark(0), commandFinishedMark(1)]);
  });

  it("sets OSC 9;4 progress at agent_start and clears at agent_settled", async () => {
    const h = createHarness();
    const writes = loadOsc(h, ALL_ON, { hyperlinks: false, marks: false, progress: true });
    await h.emit("agent_start", { type: "agent_start" });
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(writes).toEqual([progressIndeterminate(), progressClear()]);
  });

  it("clears progress at agent_end and session_shutdown too (idempotent backstops)", async () => {
    const h = createHarness();
    const writes = loadOsc(h, ALL_ON, { hyperlinks: false, marks: false, progress: true });
    await h.emit("agent_end", { type: "agent_end", messages: [] });
    await h.emit("session_shutdown", { type: "session_shutdown" });
    expect(writes).toEqual([progressClear(), progressClear()]);
  });

  it("linkifies file:line in tool results when hyperlinks are on", async () => {
    const h = createHarness();
    loadOsc(h, ALL_ON, { hyperlinks: true, marks: false, progress: false });
    const result = await h.emitToolResult({
      toolName: "grep",
      toolCallId: "t1",
      input: {},
      content: [{ type: "text", text: "match at src/app.ts:7" }],
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toBe(linkifyCitations("match at src/app.ts:7", h.cwd));
    expect(text).toContain(`${OSC}8;;`);
  });

  it("registers NOTHING on an unsupported terminal — every event is a no-op", async () => {
    const h = createHarness();
    const writes = loadOsc(h, ALL_OFF, { hyperlinks: true, marks: true, progress: true });
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 0 });
    await h.emit("agent_start", { type: "agent_start" });
    const result = await h.emitToolResult({
      toolName: "grep",
      toolCallId: "t1",
      input: {},
      content: [{ type: "text", text: "src/app.ts:7" }],
    });
    expect(writes).toEqual([]);
    expect((result.content[0] as { text: string }).text).toBe("src/app.ts:7");
  });

  it("writes nothing when the profile toggles are off, even on a supporting terminal", async () => {
    const h = createHarness();
    const writes = loadOsc(h, ALL_ON, { hyperlinks: false, marks: false, progress: false });
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 0 });
    await h.emit("agent_start", { type: "agent_start" });
    expect(writes).toEqual([]);
  });

  it("writes nothing in a non-interactive (json) context — protects the subagent channel", async () => {
    const h = createHarness();
    h.mode = "json";
    const writes = loadOsc(h, ALL_ON, { hyperlinks: true, marks: true, progress: true });
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 0 });
    await h.emit("agent_start", { type: "agent_start" });
    const result = await h.emitToolResult({
      toolName: "grep",
      toolCallId: "t1",
      input: {},
      content: [{ type: "text", text: "src/app.ts:7" }],
    });
    expect(writes).toEqual([]);
    expect((result.content[0] as { text: string }).text).toBe("src/app.ts:7");
  });

  it("writes nothing when hasUI is false", async () => {
    const h = createHarness();
    h.hasUI = false;
    const writes = loadOsc(h, ALL_ON, { hyperlinks: false, marks: true, progress: false });
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 0 });
    expect(writes).toEqual([]);
  });
});

describe("stale ctx during teardown", () => {
  const ALL_TOGGLES: OscConfig = { hyperlinks: true, marks: true, progress: true };

  it("isStaleContextError matches only the host stale-guard error", () => {
    expect(
      isStaleContextError(
        new Error("This extension ctx is stale after session replacement or reload."),
      ),
    ).toBe(true);
    expect(isStaleContextError(new Error("boom"))).toBe(false);
    expect(isStaleContextError("stale after session replacement")).toBe(false);
  });

  it("handlers degrade silently on a stale ctx instead of tripping the host guard", async () => {
    // A session replacement (reload/switch) invalidates the old ctx before its
    // teardown-path events finish delivering; the handlers must no-op cleanly.
    const h = createHarness();
    const writes = loadOsc(h, ALL_ON, ALL_TOGGLES);
    h.invalidate();
    await expect(h.emit("session_shutdown", { type: "session_shutdown" })).resolves.toBeDefined();
    await expect(
      h.emit("turn_end", { type: "turn_end", turnIndex: 0, message: {}, toolResults: [] }),
    ).resolves.toBeDefined();
    const result = await h.emitToolResult({
      toolName: "grep",
      toolCallId: "t1",
      input: {},
      content: [{ type: "text", text: "src/app.ts:7" }],
    });
    expect(writes).toEqual([]);
    expect((result.content[0] as { text: string }).text).toBe("src/app.ts:7");
  });

  it("rethrows a non-stale error from ctx access — no blanket swallow", async () => {
    const h = createHarness();
    loadOsc(h, ALL_ON, ALL_TOGGLES);
    h.invalidate("EIO: terminal gone");
    await expect(h.emit("session_shutdown", { type: "session_shutdown" })).rejects.toThrow(
      "EIO: terminal gone",
    );
  });
});
