import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "../../../../../../../apps/sypi/src/features/diagrams/engine/render.ts";
import { blank, fake, optionsOf, paletteOf, read, scratch } from "./helpers.ts";

const draw = (
  source: string,
  settings: Record<string, unknown> = {},
  directory = scratch("data"),
  kind?: "svg",
) => render({ source, kind }, optionsOf(settings), paletteOf("synthryn"), directory, undefined);

describe("SVG figures", () => {
  const SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9"/></svg>';

  it("runs rsvg-convert with the theme canvas behind the picture and the sharpness as zoom", async () => {
    const dir = scratch("svg");
    const program = fake(
      dir,
      "rsvg",
      `let s = ""; process.stdin.on("data", (c) => (s += c)); process.stdin.on("end", () => { fs.writeFileSync(dir + "/stdin", s); process.stdout.write(fs.readFileSync(dir + "/rsvg.png")); });`,
      blank(300, 200),
    );
    const done = await draw(SVG, { svgPath: program, scale: 2 });
    expect(done).toMatchObject({ kind: "svg", engine: "svg", width: 300, height: 200 });
    expect(read(dir, "stdin")).toBe(SVG);
    expect(JSON.parse(read(dir, "rsvg.args0"))).toEqual(
      expect.arrayContaining(["-f", "png", "-z", "2", "-b", paletteOf("synthryn").canvas]),
    );
  });

  it.each([
    ["a script", "<svg><script>alert(1)</script></svg>"],
    ["a file link", '<svg><image href="file:///etc/passwd"/></svg>'],
    ["a remote link", '<svg><image xlink:href="https://x.test/a.png"/></svg>'],
    ["a url() fill", '<svg><rect style="fill:url(https://x.test/a)"/></svg>'],
    ["a DOCTYPE", '<!DOCTYPE svg [<!ENTITY a SYSTEM "file:///etc/passwd">]><svg/>'],
  ])("refuses %s before starting any program", async (_name, source) => {
    const dir = scratch("svg-refuse");
    const program = fake(dir, "rsvg", "process.stdout.write(Buffer.alloc(0));");
    await expect(draw(source, { svgPath: program }, scratch("svgd"), "svg")).rejects.toThrow(
      /may not use/u,
    );
    expect(existsSync(join(dir, "rsvg.calls"))).toBe(false);
  });

  it("keeps fragment references and says how to install librsvg when it is missing", async () => {
    const fragment = '<svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/></svg>';
    await expect(
      draw(fragment, { svgPath: "/nonexistent/rsvg-convert" }, scratch("svgm"), "svg"),
    ).rejects.toThrow(/librsvg/u);
  });
});
