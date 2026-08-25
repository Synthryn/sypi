import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const application = readFileSync(new URL("./web/app.js", import.meta.url), "utf8");
const document = readFileSync(new URL("./web/index.html", import.meta.url), "utf8");
const styles = readFileSync(new URL("./web/app.css", import.meta.url), "utf8");

describe("remote workspace shell", () => {
  it("keeps the bundled frame separate from signed host transport", () => {
    expect(document).toContain('<div id="root"></div>');
    expect(document).toContain('src="./app.js"');
    expect(application).toContain("Control SyPi from your browser");
    expect(application).toContain("api/snapshot");
    expect(application).toContain("api/messages");
    expect(application).toContain("x-sypi-device");
    expect(application).not.toMatch(/Livecraft|pi-livecraft|\bAsk Pi\b/iu);
  });

  it("exposes session, model, terminal, and mobile workspace surfaces", () => {
    for (const fragment of [
      "session",
      "Open model picker",
      "DeepSeek",
      "OpenRouter",
      "Terminal",
      "Terminal input",
      "ArrowLeft",
      "ArrowUp",
      "ArrowDown",
      "ArrowRight",
    ]) {
      expect(application).toContain(fragment);
    }
    expect(styles).toContain(".workspace");
    expect(styles).toContain(".composer");
    expect(styles).toContain(".rail");
    expect(styles).toMatch(/@media\s*\(width\s*<=/u);
  });

  it("keeps Work attributable with live-tail and mobile input controls", () => {
    for (const fragment of [
      "message.ended",
      "notifyCompletedTurns",
      "deliverAs",
      "followUp",
      "steer",
      "SpeechSynthesisUtterance",
      "image/*",
      "navigator.clipboard",
    ]) {
      expect(application).toContain(fragment);
    }
    expect(styles).toMatch(/min-height:\s*44px/u);
    expect(styles).toMatch(/overflow-x:\s*auto/u);
  });
});
