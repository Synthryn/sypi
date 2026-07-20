/**
 * jardopi-caveman tests — the pure compressor (word-drop, code-span/identifier
 * preservation, determinism) and the `message_end` wiring (assistant-only,
 * default-off toggle, toolCall/thinking/signed-text passthrough).
 */
import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import { type Profile, writeProfile } from "../../core/index.ts";
import caveman from "./index.ts";
import {
  CAVEMAN_WORDS,
  type CavemanProfileView,
  compressAssistantContent,
  compressText,
} from "./compress.ts";

/** Turn the caveman output toggle on for the active (personal) profile. */
function enableOutput(): void {
  const profile: Profile & CavemanProfileView = { name: "personal", caveman: { output: true } };
  writeProfile(profile);
}

type MessageEndResult = { message?: { role: string; content: unknown[] } } | undefined;

async function emitMessageEnd(
  h: ReturnType<typeof createHarness>,
  message: unknown,
): Promise<MessageEndResult> {
  const [result] = (await h.emit("message_end", {
    type: "message_end",
    message,
  })) as MessageEndResult[];
  return result;
}

describe("compressText", () => {
  it("drops fillers and articles, tidies the whitespace they leave", () => {
    expect(compressText("just fix the really annoying bug")).toBe("fix annoying bug");
  });

  it("leaves identifiers, line-numbers, and paths untouched", () => {
    // "just" + "the" drop; getUserById, line 42, src/app.ts:12 all survive verbatim.
    expect(compressText("just look at the getUserById call on src/app.ts:12 line 42")).toBe(
      "look at getUserById call on src/app.ts:12 line 42",
    );
  });

  it("passes a pure code/identifier line through byte for byte", () => {
    const code = "error at src/app.ts:12 in handleRequest(req, res)";
    expect(compressText(code)).toBe(code);
  });

  it("preserves fenced blocks and inline spans verbatim, even droppable words inside", () => {
    const input = "just run `the really cmd` then\n```\nconst the = an; // really\n```\ndone";
    expect(compressText(input)).toBe(
      "run `the really cmd` then\n```\nconst the = an; // really\n```\ndone",
    );
  });

  it("does not eat the space after a code span", () => {
    expect(compressText("`code` really works")).toBe("`code` works");
  });

  it("keeps a droppable substring inside a real word (word boundaries)", () => {
    // "the" is droppable; "theme"/"another" are not.
    expect(compressText("the theme is another thing")).toBe("theme is another thing");
  });

  it("does not remove a bare single-letter 'a' (identifier-collision risk)", () => {
    expect(compressText("set a = 5 then run")).toBe("set a = 5 then run");
  });

  it("keeps a hyphen-joined token whose leading segment is a droppable word", () => {
    // "the"/"an" would each drop bare, but here they are segments of a hyphenated
    // token — dropping one would chew "the-thing"/"an-example" into "-thing"/"-example".
    expect(compressText("the the-thing and an-example survive")).toBe(
      "the-thing and an-example survive",
    );
  });

  it("keeps a droppable segment in the middle of a hyphen-joined token", () => {
    expect(compressText("run the well-the-known check")).toBe("run well-the-known check");
  });

  it("masks a 4-space-indented markdown code block, preserving droppable words inside", () => {
    // Without the indented-code mask, "the"/"an" inside would be dropped and the
    // code mangled to "const = ;" / "run();".
    const input = "example:\n\n    const the = an;\n    run(the);\n\ndone";
    expect(compressText(input)).toBe(input);
  });

  it("masks a tab-indented code block too", () => {
    const input = "code:\n\n\tlet the = an;\n\ndone";
    expect(compressText(input)).toBe(input);
  });

  it("still compresses an indented line that is a paragraph continuation, not a code block", () => {
    // No blank line before it -> CommonMark says paragraph text, not code: word-drops apply.
    expect(compressText("text\n    just fix the bug")).toBe("text\n    fix bug");
  });

  it("keeps markdown list indentation when a line starts with a dropped word", () => {
    expect(compressText("items:\n  - the first\n  - an other")).toBe(
      "items:\n  - first\n  - other",
    );
  });

  it("is deterministic — same input, same output", () => {
    const input = "just really fix the getX bug";
    expect(compressText(input)).toBe(compressText(compressText(input)));
    expect(compressText(input)).toBe("fix getX bug");
  });

  it("every CAVEMAN_WORD drops on its own", () => {
    for (const word of CAVEMAN_WORDS) {
      expect(compressText(`x ${word} y`)).toBe("x y");
    }
  });
});

describe("compressAssistantContent", () => {
  it("compresses text parts, leaves toolCall and thinking parts identical", () => {
    const toolCall = { type: "toolCall", id: "t1", name: "read", arguments: { path: "a.ts" } };
    const thinking = { type: "thinking", thinking: "just think the thought" };
    const result = compressAssistantContent([
      { type: "text", text: "just read the file" },
      toolCall,
      thinking,
    ]);
    expect(result).toEqual([{ type: "text", text: "read file" }, toolCall, thinking]);
    // Non-text parts are passed through by reference — never rebuilt or edited.
    expect(result?.[1]).toBe(toolCall);
    expect(result?.[2]).toBe(thinking);
  });

  it("leaves a signed text part verbatim (signature binds its bytes)", () => {
    const result = compressAssistantContent([
      { type: "text", text: "just keep the signed text", textSignature: "sig" },
    ]);
    expect(result).toBeUndefined(); // nothing changed
  });

  it("returns undefined when no text part has anything droppable", () => {
    expect(
      compressAssistantContent([{ type: "text", text: "read src/app.ts:12 in handleRequest" }]),
    ).toBeUndefined();
  });
});

describe("message_end wiring", () => {
  it("does nothing by default (no profile) — toggle is off", async () => {
    const h = createHarness();
    await h.load(caveman);
    const result = await emitMessageEnd(h, {
      role: "assistant",
      content: [{ type: "text", text: "just fix the bug" }],
    });
    expect(result).toBeUndefined();
  });

  it("compresses assistant prose when the profile sets caveman.output: true", async () => {
    const h = createHarness();
    await h.load(caveman);
    enableOutput();
    const result = await emitMessageEnd(h, {
      role: "assistant",
      model: "claude-test",
      stopReason: "stop",
      content: [{ type: "text", text: "just fix the getUserById bug on src/app.ts:12" }],
    });
    expect(result?.message?.content).toEqual([
      { type: "text", text: "fix getUserById bug on src/app.ts:12" },
    ]);
    // Role is kept and untouched fields (model) ride along on the replacement.
    expect(result?.message).toMatchObject({ role: "assistant", model: "claude-test" });
  });

  it("leaves non-assistant messages alone even when enabled", async () => {
    const h = createHarness();
    await h.load(caveman);
    enableOutput();
    const user = await emitMessageEnd(h, {
      role: "user",
      content: [{ type: "text", text: "just fix the bug" }],
    });
    expect(user).toBeUndefined();
  });

  it("does not replace an assistant message with nothing droppable", async () => {
    const h = createHarness();
    await h.load(caveman);
    enableOutput();
    const result = await emitMessageEnd(h, {
      role: "assistant",
      content: [{ type: "text", text: "read src/app.ts:12 in handleRequest" }],
    });
    expect(result).toBeUndefined();
  });

  it("stops compressing when the toggle is cleared", async () => {
    const h = createHarness();
    await h.load(caveman);
    enableOutput();
    writeProfile({ name: "personal" }); // clear the flag → back to default off
    const result = await emitMessageEnd(h, {
      role: "assistant",
      content: [{ type: "text", text: "just fix the bug" }],
    });
    expect(result).toBeUndefined();
  });
});
