import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("settings", () => {
  it("default to the built-in theme with guidance and caching on", () => {
    expect(configuration(undefined)).toEqual(DEFAULTS);
    expect(configuration(null).guidance).toBe(true);
    expect(configuration({}).cache).toBe(true);
  });

  it("take every documented value", () => {
    const set = configuration({
      theme: "paper",
      background: "#FFFFFF",
      accent: "#112233",
      transparent: true,
      scale: 3,
      textSize: 4,
      maxWidth: 800,
      maxHeight: 600,
      maxSourceChars: 500,
      mermaidEngine: "builtin",
      mmdcPath: "/opt/bin/mmdc",
      dotPath: "dot",
      plantumlPath: "plantuml",
      mmdcBrowserConfig: "/tmp/puppeteer.json",
      timeoutSeconds: 60,
      cache: false,
      cacheMegabytes: 8,
      guidance: false,
    });
    expect(set).toMatchObject({
      theme: "paper",
      background: "#ffffff",
      scale: 3,
      mermaidEngine: "builtin",
      cache: false,
    });
  });

  it("refuse values out of range, of the wrong type or unknown", () => {
    for (const bad of [
      { scale: 0 },
      { scale: 5 },
      { textSize: 1.5 },
      { maxWidth: 100 },
      { maxHeight: 9000 },
      { timeoutSeconds: 1 },
      { cacheMegabytes: 0 },
      { background: "red" },
      { accent: "#fff" },
      { mermaidEngine: "chrome" },
      { cache: "yes" },
      { theme: "Not A Theme" },
      { dotPath: "" },
      { extra: 1 },
      "text",
      [],
    ])
      expect(() => configuration(bad), JSON.stringify(bad)).toThrow(/diagrams configuration/u);
  });
});
