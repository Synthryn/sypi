import { expect, it } from "vitest";
import { DEFAULTS, settings } from "../src/config.ts";

it("no settings means the defaults; given ones replace only what they name", () => {
  expect(settings(null)).toEqual(DEFAULTS);
  expect(settings({ rate: 220, voice: "Samantha", autoReplies: true })).toEqual({
    ...DEFAULTS,
    rate: 220,
    voice: "Samantha",
    autoReplies: true,
  });
});

it.each([
  [{ rate: 10 }, "rate"],
  [{ rate: 180.5 }, "rate"],
  [{ engine: "festival" }, "engine"],
  [{ command: "say" }, "command"],
  [{ autoReplies: "yes" }, "autoReplies"],
  [{ approvalPhrase: "  " }, "approvalPhrase"],
  [{ codeBlocks: "hum" }, "codeBlocks"],
  [{ interrupt: "later" }, "interrupt"],
  [{ maxChars: 5 }, "maxChars"],
  [{ panelVoices: -1 }, "panelVoices"],
  [{ speed: 3 }, "speed"],
  [[], "object"],
])("refuses %j instead of guessing", (value, word) => {
  expect(() => settings(value)).toThrow(word);
});
