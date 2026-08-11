import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const application = readFileSync(new URL("./web/app.js", import.meta.url), "utf8");
const document = readFileSync(new URL("./web/index.html", import.meta.url), "utf8");
const styles = readFileSync(new URL("./web/app.css", import.meta.url), "utf8");

describe("remote clean-room shell", () => {
  it("keeps the workspace frame separate from authenticated transport", () => {
    expect(application).toContain('root.className = "work-view shell-frame"');
    expect(application).toContain('data-shell-slot="transcript"');
    expect(application).toContain('data-shell-slot="composer"');
    expect(application).toContain('id="action-slot"');
    expect(application).toContain('request("api/snapshot")');
    expect(application).toContain('request("api/messages"');
    expect(application).toContain('fetch(apiUrl("api/pair")');
    expect(application).toContain("async function handleAuthorizationRequired");
    expect(application).toContain("response.status === 401");
    expect(application).toContain('new CustomEvent("sypi:auth-required"');
    expect(application).toContain("sessionId,");
    expect(application).not.toMatch(/\bpi\b|\bglyph\b/iu);
  });

  it("exposes desktop sessions, a command entry, and mobile navigation", () => {
    for (const fragment of [
      'id="session-rail-list"',
      'id="rail-new-session"',
      'id="command-palette-entry"',
      'id="mobile-command-palette-entry"',
      'id="mobile-nav"',
    ]) {
      expect(document).toContain(fragment);
    }
    expect(application).toContain("function renderSessionRows(target, compact)");
    expect(application).toContain("controller.openPalette()");
    expect(styles).toContain(".session-rail {");
    expect(styles).toContain(".shell-layout {");
    expect(styles).toContain(".composer-slot {");
    expect(styles).toContain(".command-entry {");
  });

  it("keeps Work as a dense session ledger with live-tail controls", () => {
    expect(
      [
        "function workTranscriptEntries()",
        'role: "tool"',
        'kind: "decision"',
        'kind: "compaction"',
        "createTranscriptNode",
        'role="log"',
        'id="transcript-follow"',
        'id="work-status-panel"',
        'data-delivery-mode="steer"',
        'data-delivery-mode="followUp"',
        "deliverAs: deliveryMode",
        "data-retry-key",
        "data-copy-key",
        'id="composer-slash-hint"',
      ].every((fragment) => application.includes(fragment)),
    ).toBe(true);
    expect(
      [
        ".transcript-entry.tool {",
        ".transcript-entry.decision {",
        ".transcript-entry.compaction,",
        ".work-status-panel {",
        ".work-command-entry {",
        ".composer-mode-toggle {",
        ".shell-transcript-slot #upload-slot .sypi-upload-list {",
        "color: var(--sypi-coral);",
      ].every((fragment) => styles.includes(fragment)),
    ).toBe(true);
  });
});
