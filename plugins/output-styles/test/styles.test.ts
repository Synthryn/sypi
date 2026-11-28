import { afterEach, expect, test } from "vitest";
import { DEFAULTS } from "../src/config.ts";
import { loadStyles, parse, preview } from "../src/styles.ts";
import { rig } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
const box = () => {
  const made = rig();
  boxes.push(made);
  return made;
};
afterEach(() => boxes.splice(0).forEach((made) => made.remove()));

test("frontmatter gives the name and description; the body is the instruction", () => {
  const style = parse(
    "x.md",
    '---\nname: Terse\ndescription: "Say less"\n---\nUse few words.\n\nNo filler.\n',
  );
  expect(style).toEqual({
    name: "terse",
    description: "Say less",
    body: "Use few words.\n\nNo filler.",
    source: "file",
  });
});

test("a file without frontmatter is named after the file", () => {
  expect(parse("my-style.md", "Be kind.")).toMatchObject({ name: "my-style", body: "Be kind." });
});

test.each([
  ["empty.md", "---\nname: a\n---\n", /no instructions/u],
  ["Bad Name.md", "text", /not a style name/u],
  ["big.md", "x".repeat(7000), /over 6000/u],
])("%s is refused", (file, raw, reason) => {
  expect(parse(file, raw)).toMatch(reason);
});

test("user files extend the built-ins and replace one of the same name", () => {
  const { directory, writeStyle } = box();
  writeStyle("haiku.md", "---\ndescription: Verse\n---\nAnswer in haiku.");
  writeStyle("concise.md", "---\nname: concise\n---\nMine.");
  writeStyle("broken.md", "---\nname: x\n---\n");
  const { styles, problems } = loadStyles(DEFAULTS, `${directory}/styles`);
  const names = styles.map((style) => style.name);
  expect(names).toContain("haiku");
  expect(styles.find((style) => style.name === "concise")?.body).toBe("Mine.");
  expect(names.filter((name) => name === "concise")).toHaveLength(1);
  expect(problems).toEqual([expect.stringContaining("broken.md")]);
});

test("hidden built-ins disappear but default stays", () => {
  const names = loadStyles(
    { ...DEFAULTS, hiddenStyles: ["pair", "default"] },
    "/nowhere",
  ).styles.map((style) => style.name);
  expect(names).not.toContain("pair");
  expect(names).toContain("default");
});

test("a custom folder replaces the data folder's styles folder", () => {
  const { directory, writeStyle } = box();
  writeStyle("one.md", "One.");
  const names = loadStyles({ ...DEFAULTS, stylesFolder: directory }, "/nowhere").styles.map(
    (style) => style.name,
  );
  expect(names).not.toContain("one");
});

test("a preview is cut to the configured lines", () => {
  const style = parse("p.md", "a\nb\n\nc\nd");
  if (typeof style === "string") throw new Error(style);
  expect(preview(style, 2)).toBe("a\nb\n…");
  expect(preview(style, 9)).toBe("a\nb\nc\nd");
});

test("the learning built-in asks for TODO(human) exercises", () => {
  const learning = loadStyles(DEFAULTS, "/nowhere").styles.find(
    (style) => style.name === "learning",
  );
  expect(learning?.body).toContain("TODO(human)");
});
