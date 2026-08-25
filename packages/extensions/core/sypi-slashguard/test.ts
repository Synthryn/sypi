import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import extension, {
  BUILTIN_COMMANDS,
  isKnownCommand,
  levenshtein,
  parseSlashCommand,
  suggestCommand,
} from "./index.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness();
});

afterEach(() => {
  harness.cleanup();
});

async function emitInput(text: string): Promise<{ action: "continue" | "handled" }> {
  const [result] = (await harness.emit("input", {
    type: "input",
    text,
    source: "interactive",
  })) as Array<{ action: "continue" | "handled" }>;
  if (result === undefined) throw new Error("slashguard did not respond");
  return result;
}

describe("sypi-slashguard", () => {
  it("parses only a single leading slash command", () => {
    expect(parseSlashCommand("/altassain login")).toBe("altassain");
    expect(parseSlashCommand("/skill:foo bar")).toBe("skill:foo");
    expect(parseSlashCommand(" /model")).toBeUndefined();
    expect(parseSlashCommand("/usr/bin")).toBeUndefined();
    expect(parseSlashCommand("/model\nagain")).toBeUndefined();
  });

  it("keeps known builtins, extensions, and skills available", () => {
    expect(isKnownCommand("model", [])).toBe(true);
    expect(isKnownCommand("skill:anything", [])).toBe(true);
    expect(isKnownCommand("atlassian", ["atlassian"])).toBe(true);
    expect(isKnownCommand("altassain", ["atlassian"])).toBe(false);
  });

  it("suggests nearby names without guessing gibberish", () => {
    expect(levenshtein("comapct", "compact")).toBe(2);
    expect(suggestCommand("comapct", BUILTIN_COMMANDS)).toBe("compact");
    expect(suggestCommand("zzzzzzzz", BUILTIN_COMMANDS)).toBeUndefined();
  });

  it("blocks an unknown slash command and notifies with a suggestion", async () => {
    harness.commands.set("atlassian", { handler: () => {} });
    await harness.load(extension);

    expect(await emitInput("/altassain login")).toEqual({ action: "handled" });
    expect(harness.notifications).toContainEqual({
      message: "unknown command /altassain - did you mean /atlassian?",
      level: "warning",
    });
  });

  it("passes known input and gives a next action for a distant typo", async () => {
    await harness.load(extension);
    expect(await emitInput("/model")).toEqual({ action: "continue" });
    expect(await emitInput("/zzzzzzzz")).toEqual({ action: "handled" });
    expect(harness.notifications.at(-1)?.message).toContain("drop the leading /");
  });
});
