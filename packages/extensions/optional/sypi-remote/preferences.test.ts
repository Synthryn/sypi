import { describe, expect, it } from "vitest";

import { applyPreferences, getPreferences } from "./web/preferences.js";

function storage(initial: string | null = null): Storage {
  let value = initial;
  return {
    clear: () => {
      value = null;
    },
    getItem: () => value,
    key: () => null,
    length: 0,
    removeItem: () => {
      value = null;
    },
    setItem: (_key, next) => {
      value = next;
    },
  };
}

function media(query: string): MediaQueryList {
  return { matches: query.includes("color-scheme"), media: query } as MediaQueryList;
}

describe("preferences", () => {
  it("narrows malformed and obsolete stored values to safe defaults", () => {
    const saved = storage('{"version":1,"values":{"density":"bad; color:red","tts":"on"}}');

    expect(getPreferences(saved)).toMatchObject({ density: "comfortable", tts: "on" });
    expect(getPreferences(storage('{"version":99,"values":{"tts":"on"}}'))).toMatchObject({
      tts: "default",
    });
  });

  it("uses only fixed CSS values and resolves system preferences", () => {
    const properties = new Map<string, string>();
    const root = {
      dataset: {},
      style: { setProperty: (key: string, value: string) => properties.set(key, value) },
    };
    const result = applyPreferences(
      { density: "compact", colorScheme: "system", reducedMotion: "system", tts: "bad" },
      { root, matchMedia: media },
    );

    expect(result.tts).toBe("default");
    expect(root.dataset).toMatchObject({ colorScheme: "dark", reducedMotion: "normal" });
    expect(properties.get("--sypi-density-space")).toBe("0.5rem");
  });
});
