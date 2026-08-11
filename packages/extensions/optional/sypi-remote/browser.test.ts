import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  enabledCapabilitiesOnly,
  pwaSource,
  sourceContains,
  sourceOrder,
  viewportProfiles,
} from "./test-fixtures/pwa-quality.ts";

describe("remote PWA browser quality gates", () => {
  it("keeps primary layouts constrained across desktop, tablet, and phone profiles", () => {
    expect(viewportProfiles.map((profile) => profile.width)).toEqual([1440, 768, 390, 360]);
    expect(
      sourceContains(pwaSource.styles, [
        "body {",
        "overflow-x: clip",
        ".main-shell {\n  min-width: 0",
        "@media (max-width: 760px)",
        "margin-left: 0",
        "grid-template-columns: repeat(4, minmax(0, 1fr))",
        '.transcript-anchor[data-transcript-anchor="top"] {\n    display: none;',
      ]),
    ).toBe(true);
  });

  it("keeps Work mobile order as transcript, composer, then context", () => {
    expect(
      sourceOrder(pwaSource.application, [
        '<section class="conversation-column shell-transcript-slot" data-shell-slot="transcript"',
        '<div class="composer-slot" data-shell-slot="composer">',
        '<aside class="operator-column shell-context-slot" aria-label="Session context">',
        '<div id="action-slot" class="shell-action-slot"></div>',
      ]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.styles, [
        ".shell-layout {\n  grid-template-columns: minmax(0, 1fr) minmax(210px, 258px);",
        "@media (max-width: 860px) {\n  .shell-layout {\n    grid-template-columns: minmax(0, 1fr);\n    grid-template-rows: minmax(0, 1fr) auto;",
        ".conversation-column {\n    order: 1;",
        ".operator-column {\n    display: flex;",
        ".content.work-content.work-details-open .operator-column {\n    order: 2;",
      ]),
    ).toBe(true);
    expect(pwaSource.styles).not.toContain(
      ".content.work-content.work-details-open .operator-column {\n    order: -1;",
    );
    expect(pwaSource.styles).not.toContain(".operator-column {\n    display: contents;");
  });

  it("keeps the mobile conversation session-first with a reachable composer dock", () => {
    expect(
      sourceContains(pwaSource.styles, [
        "--sypi-mobile-session-height: 76px;",
        ".rail {\n    position: fixed;\n    inset: var(--sypi-topbar-height) 0 auto;",
        ".session-rail-list {\n    min-height: 0;\n    max-height: none;\n    display: flex;",
        ".session-rail-list .session-row {\n    min-width: min(196px, calc(100vw - 92px));\n    width: auto;",
        ".content.work-content {\n    height: calc(var(--visual-viewport-height, 100dvh) - var(--sypi-topbar-height));",
        ".content.work-content .transcript {\n    flex: 0 0 auto;",
        ".composer-wrap {\n    position: fixed;",
        "var(--keyboard-inset) + 8px",
        ".command-entry-mobile {\n    width: 44px;",
      ]),
    ).toBe(true);
  });

  it("keeps primary controls visible, focusable, and at least 44px tall", () => {
    expect(
      sourceContains(pwaSource.document, [
        'id="pair-button"',
        'id="session-button"',
        'id="mobile-nav"',
      ]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.application, [
        'id="send-button"',
        'id="start-terminal"',
        'id="terminal-input"',
      ]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.styles, [
        "button {\n  min-height: 44px",
        ".primary {\n  min-height: 48px",
        ".terminal-key {\n  min-width: 0;\n  min-height: 44px",
        ".terminal-key-hint {\n  margin: 8px 0 0;\n  overflow: visible;\n  overflow-wrap: anywhere;\n  text-overflow: clip;\n  white-space: normal",
        "grid-template-columns: minmax(0, 1fr);\n  grid-template-rows: auto minmax(260px, 1fr) auto",
        ".terminal-head {\n  min-width: 0",
        ".quiet-control {\n  min-height: 44px",
        "button:focus-visible,",
      ]),
    ).toBe(true);
  });

  it("preserves keyboard navigation for terminal arrows and the composer", () => {
    expect(
      sourceContains(pwaSource.application, [
        'event.key === "Enter" && (event.metaKey || event.ctrlKey)',
        'ArrowLeft: "\\u001b[D"',
        'ArrowUp: "\\u001b[A"',
        'ArrowDown: "\\u001b[B"',
        'ArrowRight: "\\u001b[C"',
        "event.preventDefault()",
        "composer.focus()",
      ]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.application, [
        "function syncVisualViewport()",
        "--visual-viewport-height",
        'document.documentElement.dataset.keyboard = keyboardInset > 0 ? "open" : "closed"',
      ]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.styles, [
        "max-height: 100%;\n    overflow-y: auto;",
        "height: calc(var(--visual-viewport-height, 100dvh) - var(--sypi-topbar-height));",
        'html[data-keyboard="open"] .mobile-nav',
      ]),
    ).toBe(true);
  });

  it("keeps terminal input honest across reconnects and responsive viewport changes", () => {
    expect(
      sourceContains(pwaSource.application, [
        "function terminalInputAvailable()",
        'state.terminalStatus === "running"',
        "function setupTerminalResize(output)",
        'op: "resize"',
        "new ResizeObserver(queueResize)",
        "function teardownTerminalResize()",
        'if (root.querySelector("#terminal-output") && root.dataset.terminalId === terminalKey) {\n    updateTerminalControls(root);',
        'if (routeChanged && state.activeModuleId === "project:terminal") teardownTerminalResize();',
        "function updateTerminalControls(root)",
        "if (!state.terminalPaused) updateTerminalOutput(true);",
        "Terminal resize failed; the existing shell size remains in use",
        'state.terminalStatus = "disconnected"',
        'state.terminalStatus = "running"',
        "Input will resume when the shell reconnects",
      ]),
    ).toBe(true);
  });

  it("replaces routine notices without covering phone task controls", () => {
    expect(
      sourceContains(pwaSource.application, [
        "let toastTimeout;",
        "let toastVersion = 0;",
        "if (toastTimeout !== undefined) clearTimeout(toastTimeout);",
        "elements.toasts.replaceChildren(item);",
        "if (version !== toastVersion) return;",
        "elements.toasts.replaceChildren();",
      ]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.document, [
        'id="toast-region"',
        'role="status"',
        'aria-live="polite"',
        'aria-atomic="true"',
      ]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.styles, [
        ".toast-region {\n    top: calc(var(--sypi-topbar-height) + 12px + env(safe-area-inset-top));",
        "#app:has(~ .toast-region .toast) .content {\n    padding-top: calc(90px + env(safe-area-inset-top));",
        "left: max(12px, env(safe-area-inset-left));",
        "bottom: auto;",
        "pointer-events: none;",
        ".toast {\n    max-width: none;",
      ]),
    ).toBe(true);
  });

  it("has deterministic capability gating semantics for rendered modules", () => {
    expect(
      enabledCapabilitiesOnly({
        capabilities: { terminal: true, voiceInput: false },
        rendered: ["terminal"],
      }),
    ).toBe(true);
    expect(
      enabledCapabilitiesOnly({ capabilities: { terminal: false }, rendered: ["terminal"] }),
    ).toBe(false);
  });

  it("keeps session switching, attachments, pairing recovery, and reconnect states reachable", () => {
    expect(
      sourceContains(pwaSource.application, [
        "api/sessions/switch",
        'id="upload-slot"',
        '"./upload.js"',
        "state.uploadController",
        "getAttachments",
        "function sessionIndicators(id)",
        'class="session-row-copy"',
        'send.status !== "failed"',
        'class="session-indicator running"',
        "sessionMetadata(session)",
        "MAX_ATTACHMENTS = 4",
        "function pairingFailure",
        'return "Pairing failed. Check the private network connection, then retry pairing."',
        'window.addEventListener("online"',
        'window.addEventListener("offline"',
      ]),
    ).toBe(true);
    expect(pwaSource.application).not.toContain("return message ||");
    expect(
      sourceContains(pwaSource.styles, [
        ".session-indicators {",
        ".session-row-copy {",
        ".session-indicator.unread {",
        ".session-indicator.error {",
      ]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.extensions, ["extension-description-toggle", "has-long-summary"]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.extensionStyles, ["-webkit-line-clamp: 3", "-webkit-line-clamp: 2"]),
    ).toBe(true);
  });

  it("renders a compact, protected project browser on every viewport", () => {
    expect(
      sourceContains(pwaSource.application, [
        "function fileBreadcrumbs(path)",
        'id="file-filter"',
        'class="files-surface',
        'class="file-row',
        "formatFileSize(",
        "formatFileModified(",
        "Changed elsewhere",
        "acknowledgeSensitive",
        "fileReadFailure(error)",
        'querySelectorAll(".file-row[data-file-path]")',
        "data-file-no-results",
        "function saveFile()",
        'if (state.fileSaveState === "saving") return;',
        "save.disabled = true",
        "save.disabled = false",
        "editor.disabled = true",
        "editor.disabled = false",
      ]),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.styles, [
        ".file-browser {",
        "grid-template-columns: minmax(280px, 0.36fr) minmax(0, 1fr)",
        ".file-row {",
        "min-height: 48px",
        ".files-surface.has-selection .file-browser-list {\n    display: none;",
        ".file-detail .editor {",
      ]),
    ).toBe(true);
  });

  it("leaves the pairing screen under explicit user control", () => {
    expect(
      sourceContains(pwaSource.application, [
        "function mountOnboardingPairing()",
        "autoPair: false",
      ]),
    ).toBe(true);
  });

  it("keeps the browser palette in CSS while syncing theme and photo surfaces", () => {
    expect(
      sourceContains(pwaSource.application, [
        'meta[name="theme-color"]',
        'getPropertyValue("--paper")',
        "root.dataset.theme = preferences.theme",
      ]),
    ).toBe(true);
    expect(pwaSource.application).not.toMatch(/(?<!&)#[0-9a-f]{3,4}(?:[0-9a-f]{2}){0,2}\b/iu);
    expect(
      sourceContains(pwaSource.styles, [
        ':root[data-theme="system"]',
        ':root[data-theme="dim"]',
        "@media (prefers-color-scheme: dark)",
        "--image-canvas: #ffffff",
        "--paper: #f7f5f0",
        "--paper: #17162a",
      ]),
    ).toBe(true);
  });

  it("keeps layout rules in external CSS while allowing runtime viewport attributes", () => {
    expect(pwaSource.application).not.toContain('document.createElement("style")');
    expect(pwaSource.application).toContain("setExternalStyle(");
    expect(pwaSource.application).not.toMatch(/(?:\.style(?:\.|\s*=)|style\s*=)/u);
    expect(
      sourceContains(pwaSource.styles, [
        ':root[data-density="compact"] .message {',
        ".module-root,",
        ".composer-more summary {",
      ]),
    ).toBe(true);
  });

  it("keeps every runtime style write behind the bounded external stylesheet bridge", () => {
    for (const source of [
      pwaSource.application,
      readFileSync(new URL("./web/content.js", import.meta.url), "utf8"),
      readFileSync(new URL("./web/diff.js", import.meta.url), "utf8"),
      readFileSync(new URL("./web/preferences.js", import.meta.url), "utf8"),
    ]) {
      expect(source).not.toMatch(/\.style(?:\.|\s*=)/u);
      expect(source).not.toMatch(/\bstyle\s*=/u);
    }
    const bridge = readFileSync(new URL("./web/dynamic-style.js", import.meta.url), "utf8");
    expect(bridge).toContain("insertRule");
    expect(bridge).toContain('"--keyboard-inset"');
    expect(bridge).toContain('"--visual-viewport-height"');
    expect(bridge).not.toContain("unsafe-inline");
  });

  it("keeps the model picker session-bound, safely grouped, and bounded", () => {
    expect(
      sourceContains(pwaSource.application, [
        "body: { sessionId, provider, id }",
        "modelCatalogMatchesSession(state.modelCatalog, sessionId)",
        'state.modelCatalogStatus === "error"',
        "const MODEL_RENDER_LIMIT = 240",
        'aria-current="true"',
        'aria-label="${escapeHtml(provider.name)} models"',
      ]),
    ).toBe(true);
  });

  it("keeps the model picker centered with one bounded phone scroll owner", () => {
    expect(pwaSource.styles).toMatch(
      /\.model-sheet\[open\]\s*\{[\s\S]*?display:\s*flex;[\s\S]*?overflow:\s*hidden;/u,
    );
    expect(pwaSource.styles).toMatch(
      /\.model-sheet\[open\]\s+\.model-list\s*\{[\s\S]*?min-height:\s*0;[\s\S]*?max-height:\s*none;[\s\S]*?overflow-y:\s*auto;/u,
    );
    expect(pwaSource.styles).toContain("width: min(640px, calc(100% - 24px));");
    expect(pwaSource.styles).toContain("margin: auto;");
    expect(pwaSource.styles).toContain(".top-actions {\n    display: none;");
    expect(pwaSource.styles).toContain(".top-actions .quiet {\n  white-space: nowrap;");
    expect(pwaSource.styles).toContain("var(--visual-viewport-height, 100dvh)");
  });
});
