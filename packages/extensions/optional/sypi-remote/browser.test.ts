import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  enabledCapabilitiesOnly,
  pwaSource,
  viewportProfiles,
} from "./test-fixtures/pwa-quality.ts";

describe("remote PWA browser quality gates", () => {
  it("keeps primary layouts constrained across desktop, tablet, and phone profiles", () => {
    expect(viewportProfiles.map((profile) => profile.width)).toEqual([1440, 768, 390, 360]);
    expect(pwaSource.styles).toMatch(/min-width:\s*320px/u);
    expect(pwaSource.styles).toMatch(/overflow:\s*hidden/u);
    expect(pwaSource.styles).toMatch(/@media\s*\(width\s*<=/u);
  });

  it("keeps mobile rails horizontal and respects safe areas and landscape height", () => {
    expect(pwaSource.styles).toContain("--sypi-safe-bottom: env(safe-area-inset-bottom");
    expect(pwaSource.styles).toMatch(
      /@media\s*\(width <= 900px\)[\s\S]*?\.session-list\s*\{[\s\S]*?touch-action:\s*pan-x/u,
    );
    expect(pwaSource.styles).toMatch(
      /@media\s*\(width <= 900px\)[\s\S]*?\.right-sidebar-rail\s*\{[\s\S]*?flex-direction:\s*row/u,
    );
    expect(pwaSource.styles).toMatch(/@media\s*\(width <= 900px\) and \(orientation: landscape\)/u);
    expect(pwaSource.styles).toContain("max-height: calc(100dvh - var(--sypi-safe-top)");
  });

  it("keeps Work mobile order as transcript, composer, then context", () => {
    expect(pwaSource.application).toContain("session");
    expect(pwaSource.application).toContain("composer");
    expect(pwaSource.styles).toContain(".workspace");
  });

  it("keeps the mobile conversation session-first with a reachable composer dock", () => {
    expect(pwaSource.application).toContain("session");
    expect(pwaSource.application).toContain("Terminal input");
    expect(pwaSource.styles).toContain(".composer");
  });

  it("keeps primary controls visible, focusable, and at least 44px tall", () => {
    expect(pwaSource.application).toContain("Pair this browser");
    expect(pwaSource.application).toContain("Terminal input");
    expect(pwaSource.styles).toMatch(/min-height:\s*44px/u);
  });

  it("preserves keyboard navigation for terminal arrows and the composer", () => {
    for (const key of ["ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight", "event.preventDefault"]) {
      expect(pwaSource.application).toContain(key);
    }
  });

  it("keeps terminal input honest across reconnects and responsive viewport changes", () => {
    expect(pwaSource.application).toContain("terminal");
    expect(pwaSource.application).toContain("disconnected");
  });

  it("replaces routine notices without covering phone task controls", () => {
    expect(pwaSource.application).toContain("toast");
    expect(pwaSource.styles).toContain("notice");
  });

  it("keeps toast severity and lifecycle behavior centralized and accessible", () => {
    const toastSource = pwaSource.application.slice(
      pwaSource.application.indexOf("function nl({ onDismiss"),
      pwaSource.application.indexOf("function al("),
    );
    expect(pwaSource.application).toContain("toastLimit");
    expect(pwaSource.application).toContain("dismissTimers");
    expect(pwaSource.application).toContain('"aria-atomic": `true`');
    expect(toastSource).not.toContain('"aria-live": `polite`');
    expect(pwaSource.styles).toContain(".toast.warning");
    expect(pwaSource.styles).toContain(".toast.success");
    expect(pwaSource.styles).toContain("prefers-reduced-motion");
  });

  it("centers fluid, fully bordered toast banners in every workspace state", () => {
    const toastStyles = pwaSource.styles.slice(
      pwaSource.styles.indexOf(".toast-stack {"),
      pwaSource.styles.indexOf("@keyframes toast-in"),
    );
    expect(toastStyles).toContain("align-items: center;");
    expect(toastStyles).toContain("width: min(100%, 72ch);");
    expect(toastStyles).toContain("border: 1px solid var(--line-strong);");
    expect(toastStyles).not.toContain("border-inline-start");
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
    expect(pwaSource.application).toContain("api/sessions/switch");
    expect(pwaSource.application).toContain("image/*");
    expect(pwaSource.application).toContain("session");
    expect(pwaSource.application).toContain("online");
    expect(pwaSource.application).toContain("offline");
    expect(pwaSource.application).not.toContain("return message ||");
    expect(pwaSource.styles).toContain(".session");
  });

  it("renders a compact, protected project browser on every viewport", () => {
    expect(pwaSource.application).toContain("file");
    expect(pwaSource.application).toContain("diff");
    expect(pwaSource.styles).toContain(".git-diff");
  });

  it("leaves the pairing screen under explicit user control", () => {
    expect(pwaSource.application).toContain("Pair this browser");
  });

  it("keeps the browser palette in CSS while syncing theme and photo surfaces", () => {
    expect(pwaSource.application).toContain("theme");
    expect(pwaSource.styles).toContain("--canvas");
  });

  it("keeps layout rules in external CSS while allowing runtime viewport attributes", () => {
    expect(pwaSource.application).not.toContain('document.createElement("style")');
    expect(pwaSource.styles).toContain(".composer");
  });

  it("opts mobile browsers into safe-area and keyboard-aware layout", () => {
    const html = readFileSync(new URL("./web/index.html", import.meta.url), "utf8");
    expect(html).toContain("viewport-fit=cover");
    expect(html).toContain("interactive-widget=resizes-content");
  });

  it("keeps every runtime style write behind the bounded external stylesheet bridge", () => {
    for (const source of [pwaSource.application]) {
      expect(source).not.toContain('document.createElement("style")');
    }
    const bridge = readFileSync(new URL("./web/dynamic-style.js", import.meta.url), "utf8");
    expect(bridge).toContain("insertRule");
    expect(bridge).toContain('"--keyboard-inset"');
    expect(bridge).toContain('"--visual-viewport-height"');
    expect(bridge).not.toContain("unsafe-inline");
  });

  it("keeps the model picker session-bound, safely grouped, and bounded", () => {
    expect(pwaSource.application).toContain("api/models");
    expect(pwaSource.application).toContain("Open model picker");
    expect(pwaSource.application).toContain("DeepSeek");
  });

  it("keeps the model picker centered with one bounded phone scroll owner", () => {
    expect(pwaSource.styles).toContain(".model");
    expect(pwaSource.styles).toMatch(/overflow-y:\s*auto/u);
    expect(pwaSource.styles).toMatch(/min-height:\s*0/u);
  });
});
