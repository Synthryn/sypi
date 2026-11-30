import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { encodePng } from "../canvas.ts";
import { find } from "../engines.ts";
import { detectKind, prune, render } from "../render.ts";
import { count, decode, dominant, optionsOf, paletteOf, pixel, scratch } from "./helpers.ts";

const FLOW =
  "flowchart TD\n A[Start] --> B{Ready?}\n B -->|yes| C[Go]\n B -->|no| D[Wait]\n D --> B";
/** Draws with the defaults (or `settings` over them) in the theme `settings.theme` names (default synthryn). */
const draw = (
  source: string,
  settings: Record<string, unknown> = {},
  directory = scratch("data"),
  kind?: "mermaid" | "dot" | "plantuml",
) => {
  const { theme, ...rest } = settings;
  return render(
    { source, kind },
    optionsOf(rest),
    paletteOf(typeof theme === "string" ? theme : "synthryn"),
    directory,
    undefined,
  );
};
const picture = async (source: string, settings: Record<string, unknown> = {}) => {
  const done = await draw(source, settings);
  return { done, image: decode(readFileSync(done.path)) };
};
const hex = (value: string): [number, number, number] =>
  [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16)) as [number, number, number];

describe("built-in renderer", () => {
  it("draws a PNG as big as it says, in the theme's canvas, surface and accent colours", async () => {
    const p = paletteOf("synthryn");
    const { done, image } = await picture(FLOW, { theme: "synthryn" });
    expect(done).toMatchObject({
      kind: "mermaid",
      engine: "builtin",
      type: "flowchart",
      cached: false,
    });
    expect([image.width, image.height]).toEqual([done.width, done.height]);
    expect(pixel(image, 0, 0)).toEqual([...hex(p.canvas), 255]);
    expect(count(image, hex(p.accent))).toBeGreaterThan(300);
    expect(count(image, hex(p.surface))).toBeGreaterThan(3000);
    expect(count(image, hex(p.ink))).toBeGreaterThan(300);
  });

  it("follows the theme: another theme changes what is drawn", async () => {
    const dark = await picture(FLOW, { theme: "synthryn" });
    const light = await picture(FLOW, { theme: "paper" });
    expect(dominant(dark.image)).not.toBe(dominant(light.image));
    expect(pixel(light.image, 0, 0)).toEqual([...hex(paletteOf("paper").canvas), 255]);
  });

  it("scales with the scale and text size settings, and shrinks to the size caps", async () => {
    const base = (await picture(FLOW, { scale: 2 })).done;
    const small = (await picture(FLOW, { scale: 1 })).done;
    expect(small.width).toBeCloseTo(base.width / 2, -1);
    const capped = await picture(FLOW, { maxWidth: 300, maxHeight: 8000 });
    expect(capped.done.width).toBeLessThanOrEqual(300);
    expect(capped.done.height / capped.done.width).toBeCloseTo(base.height / base.width, 1);
    const flat = await picture(FLOW, { maxWidth: 8000, maxHeight: 250 });
    expect(flat.done.height).toBeLessThanOrEqual(250);
  });

  it("draws state and sequence diagrams too", async () => {
    const state = await draw("stateDiagram-v2\n [*] --> A\n A --> B : go\n B --> [*]");
    expect(state).toMatchObject({ engine: "builtin", type: "state" });
    const sequence = await draw("sequenceDiagram\n A->>B: hi\n B-->>A: ok");
    expect(sequence).toMatchObject({ engine: "builtin", type: "sequence" });
    expect(sequence.width).toBeGreaterThan(100);
  });

  it("reads the line of a syntax problem back to the model", async () => {
    await expect(draw("flowchart TD\n A --> B\n C[broken")).rejects.toThrow(
      /Mermaid flowchart diagram: line 3/u,
    );
    await expect(draw("")).rejects.toThrow(/empty/u);
    await expect(
      draw(`flowchart TD\n${"A-->B\n".repeat(30)}`, { maxSourceChars: 100 }),
    ).rejects.toThrow(/limit is 100/u);
  });
});

describe("cache", () => {
  it("serves the same picture again from the data folder, until the look changes", async () => {
    const data = scratch("cache");
    const first = await draw(FLOW, {}, data);
    const second = await draw(FLOW, {}, data);
    expect([first.cached, second.cached]).toEqual([false, true]);
    expect(second.path).toBe(first.path);
    expect(first.path.startsWith(data)).toBe(true);
    const other = await draw(FLOW, { theme: "paper" }, data);
    expect(other.cached).toBe(false);
    expect(other.path).not.toBe(first.path);
    const edited = await draw(`${FLOW}\n C --> E`, {}, data);
    expect(edited.cached).toBe(false);
    expect(readdirSync(data).filter((name) => name.endsWith(".png"))).toHaveLength(3);
  });

  it("drops the least recently used pictures past the size limit, never the one just made", () => {
    const data = scratch("prune");
    for (const [index, name] of ["a", "b", "c"].entries()) {
      const file = join(data, `${name}.png`);
      writeFileSync(file, Buffer.alloc(600 * 1024));
      utimesSync(file, new Date(1000 * (index + 1)), new Date(1000 * (index + 1)));
    }
    prune(data, 1, "a.png");
    expect(readdirSync(data).toSorted()).toEqual(["a.png", "c.png"]);
    prune(data, 1, "c.png");
    expect(readdirSync(data).toSorted()).toEqual(["c.png"]);
  });
});

describe("kind detection", () => {
  it("tells PlantUML, Graphviz and Mermaid apart", () => {
    expect(detectKind("@startuml\nA -> B\n@enduml")).toBe("plantuml");
    expect(detectKind("digraph G { a -> b }")).toBe("dot");
    expect(detectKind('strict graph "x y" {\n a -- b\n}')).toBe("dot");
    expect(detectKind("graph TD\n A --> B")).toBe("mermaid");
    expect(detectKind("sequenceDiagram\n A->>B: x")).toBe("mermaid");
  });
});

/** A program in `dir` that records how it was run and answers with `png`. */
function fake(dir: string, name: string, body: string, png?: Buffer): string {
  mkdirSync(dir, { recursive: true });
  if (png) writeFileSync(join(dir, `${name}.png`), png);
  const file = join(dir, name);
  writeFileSync(
    file,
    `#!/usr/bin/env node\nconst fs = require("node:fs");\nconst dir = ${JSON.stringify(dir)}; const name = ${JSON.stringify(name)};\nconst calls = fs.existsSync(dir + "/" + name + ".calls") ? Number(fs.readFileSync(dir + "/" + name + ".calls", "utf8")) : 0;\nfs.writeFileSync(dir + "/" + name + ".calls", String(calls + 1));\nfs.writeFileSync(dir + "/" + name + ".args" + calls, JSON.stringify(process.argv.slice(2)));\nfs.writeFileSync(dir + "/" + name + ".env", process.env.PLANTUML_SECURITY_PROFILE || "");\n${body}\n`,
  );
  chmodSync(file, 0o755);
  return file;
}
const blank = (width: number, height: number) =>
  encodePng(width, height, new Uint8Array(width * height * 4).fill(200));
const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");

describe("external renderers", () => {
  it("runs dot with the theme's colours ahead of the author's, and the density from the settings", async () => {
    const dir = scratch("dot");
    const program = fake(
      dir,
      "dot",
      `let s = ""; process.stdin.on("data", (c) => (s += c)); process.stdin.on("end", () => { if (process.argv.includes("-Tcanon")) return process.stdout.write(s); fs.writeFileSync(dir + "/stdin", s); process.stdout.write(fs.readFileSync(dir + "/dot.png")); });`,
      blank(300, 200),
    );
    const done = await draw("digraph G { a -> b [color=red] }", { dotPath: program, scale: 2 });
    expect(done).toMatchObject({ kind: "dot", engine: "dot", width: 300, height: 200 });
    const sent = read(dir, "stdin");
    expect(sent.startsWith("digraph G {")).toBe(true);
    expect(sent).toMatch(new RegExp(`bgcolor="${paletteOf("synthryn").canvas}"`, "u"));
    expect(sent.indexOf(`fillcolor="${paletteOf("synthryn").surface}"`)).toBeLessThan(
      sent.indexOf("a -> b"),
    );
    expect(JSON.parse(read(dir, "dot.args0"))).toEqual(["-Tcanon"]);
    expect(JSON.parse(read(dir, "dot.args1"))).toEqual(
      expect.arrayContaining(["-Tpng", "-Gdpi=192"]),
    );
    expect(
      (
        await draw(
          "digraph G { a -> b [color=red] }",
          { dotPath: program, scale: 2 },
          scratch("dot2"),
        )
      ).cached,
    ).toBe(false);
  });

  it("asks mermaid-cli for a smaller picture once when the first one passes the size caps", async () => {
    const dir = scratch("mmdc");
    const program = fake(
      dir,
      "mmdc",
      `const o = process.argv[process.argv.indexOf("-o") + 1]; const i = process.argv[process.argv.indexOf("-i") + 1]; const c = process.argv[process.argv.indexOf("-c") + 1]; fs.writeFileSync(dir + "/source" + calls, fs.readFileSync(i)); fs.writeFileSync(dir + "/config" + calls, fs.readFileSync(c)); fs.copyFileSync(dir + "/" + (calls === 0 ? "big" : "fit") + ".png", o);`,
    );
    writeFileSync(join(dir, "big.png"), blank(3000, 400));
    writeFileSync(join(dir, "fit.png"), blank(2300, 300));
    const done = await draw('pie title Pets\n "Dogs" : 3\n "Cats" : 2', {
      mmdcPath: program,
      theme: "paper",
      maxWidth: 2400,
    });
    expect(done).toMatchObject({ engine: "mmdc", type: "pie", width: 2300 });
    expect(read(dir, "mmdc.calls")).toBe("2");
    const first = JSON.parse(read(dir, "mmdc.args0")) as string[];
    const second = JSON.parse(read(dir, "mmdc.args1")) as string[];
    const paper = paletteOf("paper");
    expect(first[first.indexOf("-b") + 1]).toBe(paper.canvas);
    expect(first[first.indexOf("-s") + 1]).toBe("2");
    expect(Number(second[second.indexOf("-s") + 1])).toBeCloseTo(2 * 0.98 * (2400 / 3000), 1);
    expect(read(dir, "source0")).toContain("pie title Pets");
    expect(JSON.parse(read(dir, "config0")).themeVariables).toMatchObject({
      background: paper.canvas,
      primaryBorderColor: paper.accent,
      darkMode: false,
    });
  });

  it("runs PlantUML in its sandbox profile with the theme in a root style", async () => {
    const dir = scratch("uml");
    const program = fake(
      dir,
      "plantuml",
      `let s = ""; process.stdin.on("data", (c) => (s += c)); process.stdin.on("end", () => { fs.writeFileSync(dir + "/stdin", s); process.stdout.write(fs.readFileSync(dir + "/plantuml.png")); });`,
      blank(200, 100),
    );
    const done = await draw("@startuml\nAlice -> Bob: hi\n@enduml", { plantumlPath: program });
    expect(done).toMatchObject({ kind: "plantuml", engine: "plantuml" });
    const sent = read(dir, "stdin");
    expect(sent).toContain(`root {\n  BackgroundColor ${paletteOf("synthryn").canvas}`);
    expect(sent).toMatch(/^@startuml\n<style>\nroot \{/u);
    expect(sent).toContain("skinparam dpi 192");
    expect(sent).toContain("Alice -> Bob: hi");
    expect(read(dir, "plantuml.env")).toBe("SANDBOX");
  });

  it("reports what a renderer said when it rejects the source", async () => {
    const dir = scratch("bad");
    const program = fake(
      dir,
      "dot",
      `process.stderr.write("Error: <stdin>: syntax error in line 1 near 'x'"); process.exit(1);`,
    );
    await expect(draw("digraph { x x }", { dotPath: program })).rejects.toThrow(
      /dot rejected the graph: Error: <stdin>: syntax error in line 1/u,
    );
  });

  it("does not claim a picture when the program printed something else", async () => {
    const dir = scratch("junk");
    const program = fake(
      dir,
      "dot",
      `process.stdin.resume(); process.stdin.on("end", () => process.stdout.write(process.argv.includes("-Tcanon") ? "digraph G { a }" : "hello"));`,
    );
    await expect(draw("digraph { a }", { dotPath: program })).rejects.toThrow(
      /did not produce a PNG/u,
    );
  });

  it("refuses dot graphs that make Graphviz read a local file, even when the name is built from pieces", async () => {
    const dir = scratch("dotfile");
    const program = fake(
      dir,
      "dot",
      `let s = ""; process.stdin.on("data", (c) => (s += c)); process.stdin.on("end", () => process.stdout.write('digraph G { a [image="/etc/hosts"] }'));`,
      blank(10, 10),
    );
    await expect(
      draw('digraph G { a [image="/etc/hosts"] }', { dotPath: program }),
    ).rejects.toThrow(/may not use image, shapefile/u);
    expect(read(dir, "dot.calls")).toBe("1");
  });

  it.skipIf(find("dot") === undefined)(
    "does not embed a local file named by image=, shapefile= or <IMG> in the real dot",
    async () => {
      const dir = scratch("realdot");
      const secret = join(dir, "secret.png");
      writeFileSync(secret, blank(50, 50));
      for (const source of [
        `digraph G { a [shape=box, image="${secret}"] }`,
        `digraph G { a [shape=box, "ima" + "ge"="${secret}"] }`,
        `digraph G { a [shape=custom, shapefile="${secret}"] }`,
        `digraph G { a [shape=none, label=<<TABLE><TR><TD><IMG SRC="${secret}"/></TD></TR></TABLE>>] }`,
      ])
        await expect(draw(source, {}, dir, "dot")).rejects.toThrow(/may not use image/u);
      const ok = await draw("digraph G { a -> b }", {}, scratch("realdot-ok"), "dot");
      expect(ok.engine).toBe("dot");
    },
  );

  it("refuses Mermaid that embeds markup, and tells mermaid-cli to sanitise strictly", async () => {
    const dir = scratch("mmdc-embed");
    const program = fake(
      dir,
      "mmdc",
      `fs.writeFileSync(dir + "/config", fs.readFileSync(process.argv[process.argv.indexOf("-c") + 1])); fs.copyFileSync(dir + "/mmdc.png", process.argv[process.argv.indexOf("-o") + 1]);`,
      blank(100, 80),
    );
    await expect(
      draw("flowchart TD\n A[\"<img src='file:///etc/hosts'>\"]", {
        mmdcPath: program,
        mermaidEngine: "mmdc",
      }),
    ).rejects.toThrow(/may not embed/u);
    expect(existsSync(join(dir, "mmdc.calls"))).toBe(false);
    await draw(FLOW, { mmdcPath: program, mermaidEngine: "mmdc" });
    expect(JSON.parse(read(dir, "config"))).toMatchObject({
      securityLevel: "strict",
      flowchart: { htmlLabels: false },
    });
    expect(JSON.parse(read(dir, "config")).secure).toEqual(
      expect.arrayContaining([
        "securityLevel",
        "themeCSS",
        "themeVariables",
        "fontFamily",
        "htmlLabels",
        "flowchart",
        "look",
        "theme",
      ]),
    );
  });

  it("refuses Mermaid directives, front-matter config, image shapes and url() before mmdc starts", async () => {
    const dir = scratch("mmdc-bypass");
    const program = fake(
      dir,
      "mmdc",
      `fs.copyFileSync(dir + "/mmdc.png", process.argv[process.argv.indexOf("-o") + 1]);`,
      blank(100, 80),
    );
    const sources = [
      'flowchart TD\n A@{ img: "file:///etc/hosts", label: "x" }',
      'flowchart TD\n A@{ icon: "fa:car" }',
      '%%{init: {"themeCSS": ".node{background:url(file:///etc/hosts)}"}}%%\nflowchart TD\n A-->B',
      "---\nconfig:\n  themeCSS: x\n---\nflowchart TD\n A-->B",
      "flowchart TD\n A-->B\n classDef c background:url(http://x/y)",
    ];
    for (const source of sources)
      await expect(draw(source, { mmdcPath: program, mermaidEngine: "mmdc" })).rejects.toThrow(
        /may not/u,
      );
    expect(existsSync(join(dir, "mmdc.calls"))).toBe(false);
  });

  it("stops the program when the call is cancelled", async () => {
    const dir = scratch("slow");
    const program = fake(dir, "dot", `setTimeout(() => {}, 60000);`);
    const controller = new AbortController();
    const running = render(
      { source: "digraph { a }", kind: undefined },
      optionsOf({ dotPath: program }),
      paletteOf("synthryn"),
      scratch("d"),
      controller.signal,
    );
    setTimeout(() => controller.abort(), 300);
    await expect(running).rejects.toThrow(/was cancelled/u);
  });

  it("says what to install, and downloads nothing, when a renderer is missing", async () => {
    const missing = {
      dotPath: "/nonexistent/dot",
      plantumlPath: "/nonexistent/plantuml",
      mmdcPath: "/nonexistent/mmdc",
    };
    await expect(draw("digraph { a }", missing)).rejects.toThrow(
      /dot is not installed, and nothing is downloaded.*Graphviz.*diagrams\.dotPath/u,
    );
    await expect(draw("@startuml\nA -> B\n@enduml", missing)).rejects.toThrow(
      /plantuml is not installed.*PlantUML/u,
    );
    await expect(draw("gantt\n title T", missing)).rejects.toThrow(
      /"gantt" needs mermaid-cli \(mmdc\).*nothing is downloaded/u,
    );
    await expect(draw("gantt\n title T", { ...missing, mermaidEngine: "builtin" })).rejects.toThrow(
      /draws flowchart, state, sequence diagrams; "gantt" is not one of them/u,
    );
    await expect(draw(FLOW, { ...missing, mermaidEngine: "mmdc" })).rejects.toThrow(
      /mmdc is not installed \(diagrams\.mermaidEngine is mmdc\)/u,
    );
  });

  it("sends Mermaid the built-in renderer can draw to mermaid-cli when mermaidEngine says so", async () => {
    const dir = scratch("force");
    const program = fake(
      dir,
      "mmdc",
      `fs.copyFileSync(dir + "/mmdc.png", process.argv[process.argv.indexOf("-o") + 1]);`,
      blank(100, 80),
    );
    const done = await draw(FLOW, { mmdcPath: program, mermaidEngine: "mmdc" });
    expect(done.engine).toBe("mmdc");
    expect(existsSync(join(dir, "mmdc.calls"))).toBe(true);
    const auto = await draw(FLOW, { mmdcPath: program });
    expect(auto.engine).toBe("builtin");
  });
});
