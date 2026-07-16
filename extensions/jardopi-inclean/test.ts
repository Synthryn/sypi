/**
 * jardopi-inclean tests — the pure transforms (ANSI-strip, filler-compress,
 * code-span preservation, determinism) and the `input`-event wiring (interactive
 * gate, default-on filler toggle, images passthrough).
 */
import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import { writeProfile } from "../../core/index.ts";
import { cleanInput, compressFiller, FILLER_WORDS, stripAnsi } from "./clean.ts";
import inclean from "./index.ts";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

type TransformResult =
  | { action: "transform"; text: string; images?: unknown }
  | { action: "continue" };

async function emitInput(
  h: ReturnType<typeof createHarness>,
  payload: { text: string; source?: string; images?: unknown },
): Promise<TransformResult> {
  const [result] = (await h.emit("input", {
    type: "input",
    text: payload.text,
    source: payload.source ?? "interactive",
    ...(payload.images !== undefined ? { images: payload.images } : {}),
  })) as TransformResult[];
  if (result === undefined) throw new Error("no input handler result");
  return result;
}

describe("stripAnsi", () => {
  it("removes SGR color sequences, keeps the text", () => {
    const colored = `${ESC}[31mred${ESC}[0m and ${ESC}[1;32mbold${ESC}[0m`;
    expect(stripAnsi(colored)).toBe("red and bold");
  });

  it("removes a BEL-terminated OSC title sequence", () => {
    expect(stripAnsi(`${ESC}]0;a title${BEL}hello`)).toBe("hello");
  });

  it("is a no-op on plain text and idempotent", () => {
    expect(stripAnsi("plain text, no escapes")).toBe("plain text, no escapes");
    const once = stripAnsi(`${ESC}[31mx${ESC}[0m`);
    expect(stripAnsi(once)).toBe(once);
  });
});

describe("compressFiller", () => {
  it("drops filler words and tidies the whitespace they leave", () => {
    expect(compressFiller("just fix the really basic bug please")).toBe("fix the basic bug");
  });

  it("keeps a filler substring inside a real word", () => {
    // "basically" is filler; "basic" is not — word boundaries protect it.
    expect(compressFiller("the basic case")).toBe("the basic case");
    expect(compressFiller("basically the basic case")).toBe("the basic case");
  });

  it("preserves fenced code and inline spans verbatim", () => {
    const input = "just run `npm just test` then\n```\nconst just = 1; // really\n```\ndone";
    // filler outside code goes; `npm just test` and the fenced block are untouched.
    expect(compressFiller(input)).toBe(
      "run `npm just test` then\n```\nconst just = 1; // really\n```\ndone",
    );
  });

  it("does not eat the space after a code span", () => {
    expect(compressFiller("`code` really works")).toBe("`code` works");
  });

  it("every FILLER_WORD is removed on its own", () => {
    for (const word of FILLER_WORDS) {
      expect(compressFiller(`x ${word} y`)).toBe("x y");
    }
  });
});

describe("cleanInput", () => {
  it("always strips ANSI; compresses filler only when enabled", () => {
    const input = `${ESC}[32mjust${ESC}[0m ship it`;
    expect(cleanInput(input, { filler: false })).toBe("just ship it");
    expect(cleanInput(input, { filler: true })).toBe("ship it");
  });

  it("is deterministic — same input, same output (cache-safe invariant)", () => {
    const input = `${ESC}[31mreally${ESC}[0m fix ${ESC}]0;t${BEL}now`;
    const a = cleanInput(input, { filler: true });
    const b = cleanInput(input, { filler: true });
    expect(a).toBe(b);
    expect(a).toBe("fix now");
  });
});

describe("input-event wiring", () => {
  it("transforms interactive input that carries ANSI, by default", async () => {
    const h = createHarness();
    await h.load(inclean);
    const result = await emitInput(h, { text: `${ESC}[31mred${ESC}[0m text` });
    expect(result).toEqual({ action: "transform", text: "red text" });
  });

  it("leaves programmatic (non-interactive) input untouched", async () => {
    const h = createHarness();
    await h.load(inclean);
    const result = await emitInput(h, { text: `${ESC}[31mred${ESC}[0m`, source: "extension" });
    expect(result).toEqual({ action: "continue" });
  });

  it("filler-compress is on by default (no profile field) — filler drops", async () => {
    const h = createHarness();
    await h.load(inclean);
    // No profile written → filler on by default → "just fix it" compresses to "fix it".
    expect(await emitInput(h, { text: "just fix it" })).toEqual({
      action: "transform",
      text: "fix it",
    });
  });

  it("filler-compress disables when the active profile sets inclean.filler: false", async () => {
    const h = createHarness();
    await h.load(inclean);
    writeProfile({ name: "personal", inclean: { filler: false } });
    // Explicitly off → ANSI-strip only, "just fix it" carries no ANSI → continue.
    expect(await emitInput(h, { text: "just fix it" })).toEqual({ action: "continue" });
    // Clearing the field returns to the default (on).
    writeProfile({ name: "personal" });
    expect(await emitInput(h, { text: "just fix it" })).toEqual({
      action: "transform",
      text: "fix it",
    });
  });

  it("echoes images back on transform", async () => {
    const h = createHarness();
    await h.load(inclean);
    const images = [{ type: "image", data: "x" }];
    const result = await emitInput(h, { text: `${ESC}[31mred${ESC}[0m`, images });
    expect(result).toEqual({ action: "transform", text: "red", images });
  });
});
