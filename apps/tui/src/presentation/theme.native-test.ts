import assert from "node:assert/strict";
import test from "node:test";
import { createThemeProvider } from "sytui";
import { DESIGN_THEMES, presentationPalette, sypiTheme } from "./theme.ts";

// §3 of the SyPi design spec, which matches `src/data/design.js` in the design reference.
const TOKENS = {
  synthryn: {
    canvas: "191919",
    surface: "232323",
    raised: "2b2b2e",
    code: "202020",
    text: "ecebe8",
    heading: "ffffff",
    muted: "a2a2ab",
    brand: "f16a46",
    focus: "a6a0f5",
    border: "3b3b3d",
    success: "70d58c",
    danger: "ed7b7b",
    warning: "e5b567",
    "role-user": "7dc7ff",
    "role-assistant": "c2a2ff",
    "role-tool": "efc47c",
    "role-error": "ff9292",
    "canvas-minimal": "10131a",
  },
  paper: {
    canvas: "f5f2ec",
    surface: "fffdfa",
    raised: "e9e4dc",
    code: "eeebe5",
    text: "282a30",
    heading: "111111",
    muted: "74737b",
    brand: "b8482b",
    focus: "6659b8",
    border: "d6d1c9",
    success: "267142",
    danger: "b63d46",
    warning: "8a5a00",
    "role-user": "155e91",
    "role-assistant": "7041a7",
    "role-tool": "805015",
    "role-error": "ad2634",
    "canvas-minimal": "f5f2ec",
  },
  midnight: {
    canvas: "191b22",
    surface: "222630",
    raised: "243046",
    code: "17202e",
    text: "ecebe8",
    heading: "ffffff",
    muted: "a2a2ab",
    brand: "625ac5",
    focus: "a6afbe",
    border: "303c50",
    success: "70d58c",
    danger: "ed7b7b",
    warning: "e5b567",
    "role-user": "7dc7ff",
    "role-assistant": "c2a2ff",
    "role-tool": "efc47c",
    "role-error": "ff9292",
    "canvas-minimal": "191b22",
  },
  mono: {
    canvas: "151515",
    surface: "252525",
    raised: "2b2b2b",
    code: "202020",
    text: "ececec",
    heading: "ffffff",
    muted: "a2a2a2",
    brand: "dedede",
    focus: "bfbfbf",
    border: "3b3b3b",
    success: "d0d0d0",
    danger: "ffffff",
    warning: "e5b567",
    "role-user": "eeeeee",
    "role-assistant": "cccccc",
    "role-tool": "bbbbbb",
    "role-error": "ffffff",
    "canvas-minimal": "151515",
  },
} as const;

void test("the four reference themes carry the specified tokens", () => {
  assert.equal(Object.entries(TOKENS).length, 4, "four reference themes");
  for (const [id, expected] of Object.entries(TOKENS)) {
    const theme = sypiTheme(id as keyof typeof TOKENS);
    assert.ok(Object.entries(expected).length > 0, `${id} defines tokens`);
    for (const [name, hex] of Object.entries(expected)) {
      assert.equal(theme.tokens[name], `truecolor:${hex}`, `${id} ${name}`);
    }
    assert.equal(theme.tokens["onbrand"], "truecolor:171717", `${id} onbrand`);
    assert.equal(theme.tokenAliases?.["accent"], "brand");
  }
});

void test("diff tints blend the status colors over the code background", () => {
  const dark = sypiTheme("synthryn").tokens;
  assert.equal(dark["diff-add-bg"], "truecolor:2e4133");
  assert.equal(dark["diff-del-bg"], "truecolor:453030");
  const paper = sypiTheme("paper").tokens;
  // 12% of #267142 over #eeebe5.
  assert.equal(paper["diff-add-bg"], "truecolor:d6dcd1");
});

void test("contrast and density variants change tokens and aliases only for their theme", () => {
  const high = sypiTheme("synthryn", { contrast: "high" });
  assert.equal(high.tokens["border"], "truecolor:777777");
  assert.equal(high.tokens["muted"], "truecolor:c6c6ce");
  assert.equal(sypiTheme("paper", { contrast: "high" }).tokens["muted"], "truecolor:4a4550");
  assert.equal(sypiTheme("synthryn").tokens["border"], "truecolor:3b3b3d");
  assert.notEqual(high.id, sypiTheme("synthryn").id);

  const compact = sypiTheme("synthryn", { density: "compact" });
  assert.match(compact.utilityAliases?.["card"] ?? "", /gap-0 p-0/u);
  assert.match(sypiTheme("synthryn").utilityAliases?.["card"] ?? "", /gap-1 p-1/u);
});

void test("every spec utility alias compiles under every theme variant", () => {
  assert.equal(Object.keys(TOKENS).length, 4, "four reference themes");
  for (const id of Object.keys(TOKENS) as (keyof typeof TOKENS)[]) {
    for (const variant of [{}, { contrast: "high" as const, density: "compact" as const }]) {
      const provider = createThemeProvider(sypiTheme(id, variant));
      for (const alias of [
        "card",
        "field",
        "field-focus",
        "btn-primary",
        "btn-outline",
        "btn-ghost",
        "chip",
        "rail",
        "rail-item-selected",
        "kbd",
        "fg-role-user",
        "bg-canvas-minimal",
        "fg-onbrand",
        "bg-diff-add-bg",
        "bg-diff-del-bg",
      ]) {
        const result = provider.compile({ utilities: [alias] });
        assert.equal(result.ok, true, `${id} ${alias}`);
      }
      const primary = provider.compile({ utilities: ["btn-primary"] });
      if (!primary.ok) throw new Error("btn-primary failed");
      assert.equal(primary.value.style.paint.foreground, "truecolor:171717");
      assert.equal(primary.value.style.paint.background, `truecolor:${TOKENS[id].brand}`);
    }
  }
});

void test("presentation palettes agree with the theme tokens", () => {
  const palette = presentationPalette("synthryn");
  assert.equal(palette.roleUser, "truecolor:7dc7ff");
  assert.equal(palette.canvasMinimal, "truecolor:10131a");
  assert.equal(presentationPalette("paper").canvasMinimal, "truecolor:f5f2ec");
});

const luminance = (token: string | undefined): number => {
  const hex = (token ?? "").replace("truecolor:", "");
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string | undefined, b: string | undefined): number => {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].toSorted((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

void test("every palette gives a selected segment its own fill that keeps text legible", () => {
  const ids = Object.keys(DESIGN_THEMES) as (keyof typeof DESIGN_THEMES)[];
  assert.ok(ids.length >= 7, "every shipped palette is checked");
  for (const id of ids) {
    const { tokens } = sypiTheme(id);
    assert.notEqual(tokens["selection"], tokens["raised"], `${id} selection differs from raised`);
    assert.ok(
      contrast(tokens["selection"], tokens["raised"]) >= 1.2,
      `${id} selection stands out on a raised track`,
    );
    for (const text of ["heading", "text"]) {
      assert.ok(
        contrast(tokens["selection"], tokens[text]) >= 4.5,
        `${id} ${text} on selection keeps AA contrast`,
      );
    }
  }
});
