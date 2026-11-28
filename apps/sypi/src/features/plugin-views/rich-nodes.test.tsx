import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "./index.tsx";
import { pictureWithin } from "./rich-nodes.tsx";
import { delivery, fakeViews, holdBack } from "./testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mountRoot(root: PublicClientNode, settings = {}) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ root })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    settings,
    columns: 90,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return m;
}
const group = (...children: PublicClientNode[]): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Panel",
  children,
});
const rowsOf = (frame: string) => frame.split("\n");

describe("a package's rich panel nodes", () => {
  it("draws a diff with its file header and coloured change rows", async () => {
    const m = await mountRoot(
      group({
        kind: "diff",
        nodeId: "d",
        label: "AGENTS.md",
        text: "@@ -1,2 +1,2 @@\n keep\n-old line\n+new line",
      }),
    );
    const frame = m.view.frame();
    expect(frame).toContain("AGENTS.md");
    expect(frame).toContain("old line");
    expect(frame).toContain("new line");
    expect(frame).not.toContain("@@");
  });

  it("aligns table columns and right-aligns the column that asks for it", async () => {
    const m = await mountRoot(
      group({
        kind: "table",
        nodeId: "t",
        columns: [
          { label: "Job", align: "left" },
          { label: "Ms", align: "right" },
        ],
        rows: [
          ["build", "5"],
          ["a-much-longer-job", "1200"],
        ],
      }),
    );
    const rows = rowsOf(m.view.frame());
    const end = (text: string) => {
      const row = rows.find((line) => line.includes(text)) ?? "";
      return row.indexOf(text) + text.length;
    };
    expect(end("1200")).toBe(end("5"));
    expect(end("Ms")).toBe(end("5"));
  });

  it("draws code with its text", async () => {
    const m = await mountRoot(
      group({ kind: "code", nodeId: "c", language: "ts", text: "const answer = 42;" }),
    );
    expect(m.view.frame()).toContain("const answer = 42;");
  });

  it("draws a progress bar whose width and glyphs are settings", async () => {
    const node: PublicClientNode = {
      kind: "progress",
      nodeId: "p",
      label: "Index",
      value: 1,
      max: 2,
    };
    const first = await mountRoot(group(node));
    const frame = first.view.frame();
    expect(frame).toContain("Index");
    expect(frame).toContain("50%");
    expect(frame.match(/█/gu)?.length).toBe(10);
    await unmount?.();
    const second = await mountRoot(group(node), {
      pluginViews: {
        progressWidth: 8,
        progressFill: "#",
        progressEmpty: "-",
        progressPercent: false,
      },
    });
    const changed = second.view.frame();
    expect(changed).toContain("####----");
    expect(changed).not.toContain("50%");
  });

  it("draws a row of badges", async () => {
    const m = await mountRoot(
      group({
        kind: "badges",
        nodeId: "b",
        items: [
          { label: "clean", tone: "success" },
          { label: "3 behind", tone: "warning" },
        ],
      }),
    );
    expect(m.view.frame()).toContain("clean");
    expect(m.view.frame()).toContain("3 behind");
  });

  it("refuses a picture outside the workspace and the package's data folder", async () => {
    const m = await mountRoot(
      group({ kind: "image", nodeId: "i", path: "/etc/hosts", alt: "hosts" }),
    );
    expect(m.view.frame()).toContain("outside the workspace");
  });
});

const roots = () => {
  const base = mkdtempSync(join(tmpdir(), "panel-images-"));
  const inside = join(base, "data");
  mkdirSync(inside);
  writeFileSync(join(inside, "a.png"), "x");
  writeFileSync(join(base, "secret.png"), "x");
  symlinkSync(join(base, "secret.png"), join(inside, "link.png"));
  return { base, inside };
};

describe("which pictures a package may show", () => {
  it("takes a relative or an absolute path inside a root", async () => {
    const { inside } = roots();
    expect(await pictureWithin("a.png", [inside])).toMatch(/a\.png$/u);
    expect(await pictureWithin(join(inside, "a.png"), [inside])).toMatch(/a\.png$/u);
  });

  it("refuses a missing file, another folder and a link that leaves the root", async () => {
    const { base, inside } = roots();
    expect(await pictureWithin("nope.png", [inside])).toBeUndefined();
    expect(await pictureWithin(join(base, "secret.png"), [inside])).toBeUndefined();
    expect(await pictureWithin("link.png", [inside])).toBeUndefined();
  });
});
