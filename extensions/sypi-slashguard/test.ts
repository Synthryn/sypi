import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import extension, {
  BUILTIN_COMMANDS,
  isKnownCommand,
  levenshtein,
  parseSlashCommand,
  suggestCommand,
} from "./index.ts";

interface InputResult {
  action: "continue" | "handled" | "transform";
}

/** Emit one `input` event and return the first handler's result. */
async function emitInput(h: ReturnType<typeof createHarness>, text: string): Promise<InputResult> {
  const [result] = (await h.emit("input", {
    type: "input",
    text,
    source: "interactive",
  })) as InputResult[];
  if (result === undefined) throw new Error("no input handler responded");
  return result;
}

describe("parseSlashCommand", () => {
  it("extracts the leading command name", () => {
    expect(parseSlashCommand("/altassain login")).toBe("altassain");
    expect(parseSlashCommand("/atlassian")).toBe("atlassian");
    expect(parseSlashCommand("/model")).toBe("model");
    expect(parseSlashCommand("/skill:foo bar")).toBe("skill:foo");
    expect(parseSlashCommand("/foo   ")).toBe("foo");
  });

  it("ignores input that is not a single-token-leading slash command", () => {
    expect(parseSlashCommand("hello world")).toBeUndefined();
    expect(parseSlashCommand("please run /foo")).toBeUndefined();
    // Leading whitespace before the slash — not a command attempt.
    expect(parseSlashCommand(" /foo")).toBeUndefined();
    // A filesystem path, not a command.
    expect(parseSlashCommand("/usr/bin")).toBeUndefined();
    // Multi-line input is never a command.
    expect(parseSlashCommand("/foo\nbar")).toBeUndefined();
    // Uppercase does not match Pi's lowercase command grammar.
    expect(parseSlashCommand("/HELP")).toBeUndefined();
    expect(parseSlashCommand("")).toBeUndefined();
  });
});

describe("isKnownCommand", () => {
  it("accepts skill invocations unconditionally", () => {
    expect(isKnownCommand("skill:anything", [])).toBe(true);
  });

  it("accepts Pi builtins including the hidden /debug", () => {
    expect(isKnownCommand("model", [])).toBe(true);
    expect(isKnownCommand("debug", [])).toBe(true);
  });

  it("accepts currently-registered commands (extension, prompt, skill)", () => {
    expect(isKnownCommand("atlassian", ["atlassian"])).toBe(true);
    expect(isKnownCommand("mytemplate", ["mytemplate"])).toBe(true);
  });

  it("rejects a typo that matches nothing", () => {
    expect(isKnownCommand("altassain", ["atlassian"])).toBe(false);
  });
});

describe("levenshtein", () => {
  it("computes edit distance", () => {
    expect(levenshtein("", "abc")).toBe(3);
    expect(levenshtein("abc", "")).toBe(3);
    expect(levenshtein("abc", "abc")).toBe(0);
    expect(levenshtein("comapct", "compact")).toBe(2);
    expect(levenshtein("sesion", "session")).toBe(1);
  });
});

describe("suggestCommand", () => {
  it("picks the intended command for 1-2 char typos", () => {
    expect(suggestCommand("comapct", BUILTIN_COMMANDS)).toBe("compact");
    expect(suggestCommand("sesion", BUILTIN_COMMANDS)).toBe("session");
    expect(suggestCommand("altassain", [...BUILTIN_COMMANDS, "atlassian"])).toBe("atlassian");
  });

  it("returns undefined for gibberish that is too far from any command", () => {
    expect(suggestCommand("zzzzzzzz", BUILTIN_COMMANDS)).toBeUndefined();
  });
});

describe("sypi-slashguard input guard", () => {
  it("blocks an unknown slash command and notifies with a suggestion", async () => {
    const h = createHarness();
    h.commands.set("atlassian", { handler: () => {} });
    await h.load(extension);

    const result = await emitInput(h, "/altassain login");
    expect(result.action).toBe("handled");
    expect(h.notifications).toHaveLength(1);
    const note = h.notifications[0];
    expect(note?.level).toBe("warning");
    expect(note?.message).toContain("/altassain");
    expect(note?.message).toContain("did you mean /atlassian?");
  });

  it("blocks an unknown command with no near match and gives no false suggestion", async () => {
    const h = createHarness();
    await h.load(extension);

    const result = await emitInput(h, "/zzzzzzzz");
    expect(result.action).toBe("handled");
    expect(h.notifications[0]?.message).toContain("unknown command /zzzzzzzz");
    expect(h.notifications[0]?.message).not.toContain("did you mean");
  });

  it("still names an action when it has no command to suggest", async () => {
    const h = createHarness();
    await h.load(extension);

    await emitInput(h, "/zzzzzzzz");
    // The turn is cancelled either way, so the no-match branch owes the typist a
    // next step just as much as the branch that has a name to offer.
    expect(h.notifications[0]?.message).toContain("drop the leading / to send it as a message");
  });

  it("passes known commands, builtins, skills, and non-command text untouched", async () => {
    const h = createHarness();
    h.commands.set("atlassian", { handler: () => {} });
    await h.load(extension);

    for (const text of [
      "/atlassian",
      "/model",
      "/debug",
      "/skill:reviewer diff",
      "hello, please help me",
      "/usr/local/bin",
      " /atlassian",
      "let me check /foo later",
    ]) {
      const result = await emitInput(h, text);
      expect(result.action, `expected "${text}" to pass through`).toBe("continue");
    }
    expect(h.notifications).toHaveLength(0);
  });
});
